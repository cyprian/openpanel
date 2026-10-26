import { defineRoutes } from '../../http/define';
import { getGeoLocation } from '../../clients/geo';
import { getCountry } from '../report/report.constants';
const EU_CODES = new Set(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE']);
export const locationRoutes=defineRoutes(app=>app.get('/location',async ({ctx,client,status})=>{
 const project=client.projectId ? await ctx.db.project.findUnique({where:{id:client.projectId},select:{enableLocationLookup:true}}) : null;
 if(!project?.enableLocationLookup) return status(403,{error:'Forbidden',message:'Location lookup is not enabled for this project'});
 const geo=await getGeoLocation(ctx.ip);
 const code=geo.country ?? null;
 return {country:code ? getCountry(code) ?? null : null,country_code:code,is_eu:code ? EU_CODES.has(code):false};
},{clientAuth:{label:'Location'},detail:{tags:['Location']}}));
