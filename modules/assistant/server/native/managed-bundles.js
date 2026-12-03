import {mkdir,lstat,realpath,rename,symlink,unlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

// Plugin-manager installations have their own node_modules and take precedence
// over the host. Updating package.json alone leaves an old web bundle active.
// Pin only the two deployment-owned entries; retain previous entries for rollback.
export async function alignManagedBundles(directory){
  const require=createRequire(import.meta.url);
  for(const name of ['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']){
    const host=await realpath(path.dirname(require.resolve(name+'/package.json')));
    const target=path.join(directory,'node_modules',name);
    let exists=false;
    try{
      await lstat(target);exists=true;
      try{if(await realpath(target)===host)continue;}catch(error){if(error.code!=='ENOENT')throw error;}
    }catch(error){if(error.code!=='ENOENT')throw error;}
    await mkdir(path.dirname(target),{recursive:true});
    if(!exists){await symlink(host,target,process.platform==='win32'?'junction':'dir');continue;}
    const backups=path.join(directory,'.atb-managed-backups'),id=randomUUID();
    await mkdir(backups,{recursive:true});
    const previous=path.join(backups,path.basename(name)+'-'+id),staged=path.join(backups,'.staged-'+id);
    await symlink(host,staged,process.platform==='win32'?'junction':'dir');
    let moved=false;
    try{
      await rename(target,previous);moved=true;
      await rename(staged,target);
    }catch(error){
      if(moved)await rename(previous,target);
      await unlink(staged); // Only our freshly created link, never its target.
      throw error;
    }
  }
}
