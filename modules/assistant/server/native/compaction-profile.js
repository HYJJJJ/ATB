import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {parseDocument} from 'yaml';

export const compactionBundle='atb-dsh-compaction-defaults';

// A deployment bundle runs before the editable profile layer. Refresh from
// the installed upstream declarations so future DSH tools and prompts survive;
// the user's native preset editor remains the final authority.
export async function prepareCompactionBundle(profileDirectory){
  const require=createRequire(import.meta.url);
  const upstream=path.dirname(require.resolve('@deepseek-ai/dsh-web-app/package.json'));
  const patches=[];
  for(const preset of ['standard','ptc','cordis']){
    const file=path.join(upstream,'presets',preset+'.patch.yml');
    const document=parseDocument(await readFile(file,'utf8'),{customTags:[{
      tag:'tag:yaml.org,2002:js',resolve:value=>({__jsExpr:value.replace(/\bbaseUrl\b/g,JSON.stringify(pathToFileURL(file).href))}),
    }]});
    if(document.errors.length)throw document.errors[0];
    const row=document.toJSON()[0].insert.find(item=>item.id==='preset-'+preset);
    let count=0;
    const adapt=rows=>{for(const child of rows){
      if(child.id==='compaction-basic'){
        child.config={headroomTokens:4096,maxTokens:4096,...child.config};count++;
      }else if(child.group&&Array.isArray(child.config))adapt(child.config);
    }};
    adapt(row.config.plugins);
    if(!count)throw Error('DSH preset '+preset+' is missing its compaction configuration');
    patches.push({id:row.id,config:row.config});
  }
  const directory=path.join(profileDirectory,'node_modules',compactionBundle);
  await mkdir(directory,{recursive:true});
  await writeFile(path.join(directory,'package.json'),JSON.stringify({name:compactionBundle,version:'1.0.0',private:true,dsh:{bundle:{patch:'./cordis.patch.json'}}}),{mode:0o600});
  await writeFile(path.join(directory,'cordis.patch.json'),JSON.stringify(patches),{mode:0o600});
}
