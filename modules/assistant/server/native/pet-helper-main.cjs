// Embedded helper: ATB owns the application icon and tray. Keep upstream
// animation/windows/IPC, but suppress the helper's standalone tray factory.
const {app}=require('electron');
const trayModule=require('./main/tray.js');
trayModule.createTray=()=>({start:async()=>{},refresh:async()=>{},exists:()=>false,destroy(){}});
app.on('browser-window-created',(_event,win)=>{
  const hide=()=>{if(!win.isDestroyed())win.setSkipTaskbar(true);};
  hide();for(const event of ['show','focus','restore'])win.on(event,hide);
});
require('./main.js');
if(process.platform==='win32')app.setAppUserModelId('local.atb.desktop');
