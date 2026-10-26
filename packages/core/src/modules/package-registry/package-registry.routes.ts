import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdir,readdir,rename,rm,stat,writeFile } from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import path from 'node:path';
import {defineRoutes} from '../../http/define';
const PACKAGE_NAME=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILENAME=/^[A-Za-z0-9][A-Za-z0-9._+!-]*(?:\.whl|\.tar\.gz)$/;
class RegistryError extends Error { constructor(message:string,readonly statusCode:number){super(message);} }
function normalize(name:string):string { const value=name.toLowerCase().replace(/[-_.]+/g,'-'); if(!PACKAGE_NAME.test(value))throw new RegistryError('Invalid package name',400);return value; }
function filename(name:string):string { if(name!==path.basename(name)||!FILENAME.test(name))throw new RegistryError('Invalid distribution filename',400);return name; }
function escape(value:string):string {return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function html(title:string,body:string):Response {return new Response(`<!doctype html><html><head><title>${escape(title)}</title></head><body>${body}</body></html>`,{headers:{'content-type':'text/html; charset=utf-8'}});}
async function files(dir:string):Promise<string[]> {try{return (await readdir(dir,{withFileTypes:true})).filter(entry=>entry.isFile()&&FILENAME.test(entry.name)).map(entry=>entry.name).sort();}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}}
export const packageRegistryRoutes=defineRoutes((app,deps)=>{
 const root=path.resolve(deps.config.packageRegistry?.storageDir??'/var/lib/openpanel/packages');
 return app.onError(({error,status})=>{if(error instanceof RegistryError)return status(error.statusCode,{message:error.message});})
 .get('/packages/simple',async()=>{let entries:string[]=[];try {const dirs=await readdir(root,{withFileTypes:true});entries=dirs.filter(entry=>entry.isDirectory()&&PACKAGE_NAME.test(entry.name)).map(entry=>entry.name);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}return html('OpenPanel Package Index',entries.sort().map(name=>`<a href="./${name}/">${name}</a>`).join('\n'));})
 .get('/packages/simple/:packageName',async({params,status})=>{const name=normalize(params.packageName);const names=await files(path.join(root,name));if(!names.length)return status(404,{message:'Package not found'});return html(`Links for ${name}`,names.map(file=>`<a href="../../files/${name}/${encodeURIComponent(file)}">${escape(file)}</a>`).join('\n'));})
 .get('/packages/files/:packageName/:filename',async({params,status})=>{const name=normalize(params.packageName);const file=filename(params.filename);const filePath=path.join(root,name,file);try{await stat(filePath);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return status(404,{message:'Package file not found'});throw error;}return new Response(Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream<Uint8Array>,{headers:{'content-type':file.endsWith('.whl')?'application/zip':'application/gzip','cache-control':'public, max-age=31536000, immutable'}});})
 .put('/packages/api/:packageName/:filename',async({headers,params,body,status})=>{
 const token=deps.config.packageRegistry?.token;
 if(!token)return status(503,{message:'Package registry upload is not configured'});
 const provided=headers.authorization?.startsWith('Bearer ')?headers.authorization.slice(7):'';
 const supplied=Buffer.from(provided),expected=Buffer.from(token);
 if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return status(401,{message:'Invalid package registry token'});
 const name=normalize(params.packageName),file=filename(params.filename);
 const data=body instanceof ArrayBuffer?Buffer.from(body):Buffer.isBuffer(body)?body:null;
 if(!data?.length)return status(400,{message:'Package file body is required'});
 const dir=path.join(root,name);await mkdir(dir,{recursive:true});const dest=path.join(dir,file),temp=`${dest}.${randomUUID()}.tmp`;
 try{await writeFile(temp,data);await rename(temp,dest);}catch(error){await rm(temp,{force:true});throw error;}
 return status(201,{package:name,filename:file,sizeBytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),indexUrl:`/packages/simple/${name}/`,fileUrl:`/packages/files/${name}/${file}`});
 },{parse:'arrayBuffer'});
});
