import { z } from 'zod';
import { defineRoutes } from '../../http/define';
import { validateIngestRequest } from '../ingest/src/client-auth';
import { MlUploadError } from './ml.service';
import { zCreateMlRun, zUpdateMlRun, zLogMlMetrics, zLogMlImage, zLogMlEvaluation } from './ml.constants';

const params = z.object({runId:z.string()});
const clientAuth = { ingest: validateIngestRequest };
export const mlRoutes = defineRoutes((app) => app
  .onError(({error,status}) => { if(error instanceof MlUploadError) return status(error.status, {message:error.message}); })
  .post('/ml/runs', async ({ctx,client,body,status}) => {
    const project = client.projectId ? await ctx.db.project.findUnique({where:{id:client.projectId}}) : null;
    if(!project?.types.includes('ml') || client.type === 'read') return status(400, {message:'Client is not attached to an ML project'});
    const mlProject = await ctx.services.ml.resolveMlProject({projectId:project.id,name:body.project,clientId:client.id});
    const run = await ctx.services.ml.createMlRun({...body,projectId:project.id,mlProjectId:mlProject.id,clientId:client.id,status:'running'});
    return status(201,{id:run.id,projectId:project.id,mlProjectId:mlProject.id,name:run.name,status:run.status});
  },{clientAuth,body:zCreateMlRun.extend({clientId:z.string().optional(),clientSecret:z.string().optional()})})
  .patch('/ml/runs/:runId',async ({ctx,client,params,body,status}) => {
    const run = client.projectId ? await ctx.services.ml.getMlRunById({id:params.runId,projectId:client.projectId}) : null;
    if(!run || client.type==='read') return status(404,{message:'Run not found'});
    const updated=await ctx.services.ml.updateMlRun({id:run.id,projectId:run.projectId,...body});
    return {id:updated.id,status:updated.status};
  },{clientAuth,params,body:zUpdateMlRun})
  .post('/ml/runs/:runId/log',async ({ctx,client,params,body,status}) => {
    const run=client.projectId ? await ctx.services.ml.getMlRunById({id:params.runId,projectId:client.projectId}) : null;
    if(!run || client.type==='read') return status(404,{message:'Run not found'});
    return status(202,await ctx.services.ml.logMlMetrics({projectId:run.projectId,runId:run.id,...body,createdAt:body.timestamp ? new Date(body.timestamp):undefined}));
  },{clientAuth,params,body:zLogMlMetrics})
  .post('/ml/runs/:runId/images',async ({ctx,client,params,body,status}) => {
    const run=client.projectId ? await ctx.services.ml.getMlRunById({id:params.runId,projectId:client.projectId}) : null;
    if(!run || client.type==='read') return status(404,{message:'Run not found'});
    const image=await ctx.services.ml.persistMlImage({projectId:run.projectId,run,name:body.name,image:body,step:body.step,epoch:body.epoch});
    return status(202,{id:image.id,name:image.kind,step:image.step,epoch:image.epoch,width:image.width,height:image.height,sizeBytes:image.sizeBytes});
  },{clientAuth,params,body:zLogMlImage})
  .post('/ml/runs/:runId/evaluations',async ({ctx,client,params,body,status}) => {
    const run=client.projectId ? await ctx.services.ml.getMlRunById({id:params.runId,projectId:client.projectId}) : null;
    if(!run || client.type==='read') return status(404,{message:'Run not found'});
    const images=[];
    for(const image of body.images) images.push(await ctx.services.ml.persistMlImage({projectId:run.projectId,run,name:image.name,image,step:body.step,epoch:body.epoch}));
    const row=await ctx.services.ml.createMlEvaluationRow({projectId:run.projectId,runId:run.id,...body,imageIds:images.map(image=>image.id)});
    return status(202,{id:row.id,sampleId:row.sampleId,step:row.step,epoch:row.epoch,metrics:row.metrics,imageIds:row.imageIds});
  },{clientAuth,params,body:zLogMlEvaluation})
);
