import {rename} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

// Windows readers can briefly hold the destination without FILE_SHARE_DELETE.
// Retry only the atomic filesystem replacement, never model or tool execution.
export async function replaceFile(source,target){
  for(let attempt=0;;attempt++){
    try{await rename(source,target);return;}
    catch(error){
      if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=8)throw error;
      await delay(25*(attempt+1));
    }
  }
}
