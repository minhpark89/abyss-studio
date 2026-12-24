import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';

const execFileAsync=promisify(execFile);
const CACHE_TTL_MS=1200;

export const RESERVED_DEDICATED_DIRS=new Set([
  'settings','profiles','dedicated','dedicated-credentials',
  'credentials','profile-credentials','extensions','native-hosts','inventory',
]);

let cachedSnapshot=null;
let cachedAt=0;
let inFlightQuery=null;

export function invalidateChromeProcessCache(){
  cachedSnapshot=null;
  cachedAt=0;
}

export function normalizeDirPath(p){
  const raw=String(p || '').trim().replace(/^"+|"+$/g,'').replaceAll('/','\\').replace(/\\+$/,'');
  return process.platform==='win32'?raw.toLowerCase():raw;
}

export function extractUserDataDir(commandLine){
  const cmd=String(commandLine || '');
  const match=/--user-data-dir=(?:"([^"]+)"|([^\s"]+))/i.exec(cmd);
  return match?(match[1] || match[2] || '').trim():'';
}

export function extractProxyArg(commandLine){
  const cmd=String(commandLine || '');
  const match=/--proxy-server=(?:"([^"]+)"|([^\s"]+))/i.exec(cmd);
  return match?(match[1] || match[2] || '').trim():'';
}

export function channelChromeRoot({localAppData=process.env.LOCALAPPDATA}={}){
  return path.join(String(localAppData || ''),'AbyssStudio','ChannelChrome');
}

export function personalChromeLocalAppData(opts={}){
  const localAppData=Object.hasOwn(opts,'localAppData')?opts.localAppData:process.env.LOCALAPPDATA;
  const userProfile=Object.hasOwn(opts,'userProfile')?opts.userProfile:process.env.USERPROFILE;
  const direct=String(localAppData || '').trim();
  if(direct && fs.existsSync(path.join(direct,'Google','Chrome','User Data','Local State'))){
    return direct;
  }
  const prof=String(userProfile || '').trim();
  const explicitUserProfile=Object.hasOwn(opts,'userProfile');
  const tmpNorm=normalizeDirPath(os.tmpdir());
  const directNorm=normalizeDirPath(direct);
  const insideTemp=Boolean(tmpNorm && directNorm && (directNorm===tmpNorm || directNorm.startsWith(tmpNorm+'\\')));
  if(prof && (explicitUserProfile || !insideTemp)){
    const winLocal=path.join(prof,'AppData','Local');
    if(fs.existsSync(path.join(winLocal,'Google','Chrome','User Data','Local State'))){
      return winLocal;
    }
  }
  return direct;
}

export function personalChromeUserDataDir(opts={}){
  const explicitOverride=!Object.hasOwn(opts,'localAppData') && !Object.hasOwn(opts,'userProfile')
    ?String(process.env.ABYSS_PC_CHROME_USER_DATA || '').trim()
    :'';
  if(explicitOverride)return explicitOverride;
  return path.join(personalChromeLocalAppData(opts),'Google','Chrome','User Data');
}

export function isPersonalChromeDir(dirPath,opts={}){
  const norm=normalizeDirPath(dirPath);
  if(!norm)return true;
  if(norm.includes('\\google\\chrome\\user data'))return true;
  const resolvedLocal=personalChromeLocalAppData(opts);
  if(!resolvedLocal)return false;
  const personal=normalizeDirPath(personalChromeUserDataDir(opts));
  return norm===personal || norm.startsWith(personal+'\\');
}

export function isValidDedicatedDir(dirPath,{localAppData=process.env.LOCALAPPDATA}={}){
  if(!dirPath || !localAppData)return false;
  if(isPersonalChromeDir(dirPath,{localAppData}))return false;
  const base=normalizeDirPath(channelChromeRoot({localAppData}));
  const target=normalizeDirPath(dirPath);
  if(!base || !target.startsWith(base+'\\'))return false;
  const rest=target.slice(base.length+1);
  if(!rest || rest.includes('\\') || rest.includes('/') || rest==='.' || rest==='..')return false;
  if(rest.startsWith('pc-chrome-') || RESERVED_DEDICATED_DIRS.has(rest))return false;
  return /^[\w-]+$/i.test(rest);
}

export function readPersonalActiveDirectories(opts={}){
  const userDataDir=personalChromeUserDataDir(opts);
  if(!userDataDir)return [];
  const file=path.join(userDataDir,'Local State');
  try{
    const state=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    const active=Array.isArray(state?.profile?.last_active_profiles)
      ?state.profile.last_active_profiles.filter(d=>typeof d==='string' && /^(Default|Profile \d+)$/.test(d))
      :[];
    if(active.length)return [...new Set(active)];
    const lastUsed=state?.profile?.last_used;
    if(typeof lastUsed==='string' && /^(Default|Profile \d+)$/.test(lastUsed))return [lastUsed];
    return [];
  }catch{
    return [];
  }
}

export async function queryChromeProcesses(){
  if(process.platform!=='win32')return [];
  const ps=String.raw`
$procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
  [PSCustomObject]@{
    pid = [int]$_.ProcessId
    parentPid = [int]$_.ParentProcessId
    ramMB = [math]::Round(([double]$_.WorkingSetSize) / 1MB, 1)
    executablePath = [string]$_.ExecutablePath
    commandLine = [string]$_.CommandLine
  }
}
@($procs) | ConvertTo-Json -Compress -Depth 3
`;
  try{
    const {stdout}=await execFileAsync(
      'powershell.exe',
      ['-NoProfile','-NonInteractive','-Command',ps],
      {windowsHide:true,timeout:10_000,maxBuffer:6*1024*1024},
    );
    const trimmed=String(stdout || '').trim();
    if(!trimmed)return [];
    const parsed=JSON.parse(trimmed);
    return Array.isArray(parsed)?parsed:[parsed];
  }catch{
    return [];
  }
}

export function summarizeChromeProcesses(rawProcesses,{localAppData=process.env.LOCALAPPDATA,personalActiveDirs=null}={}){
  const list=(Array.isArray(rawProcesses)?rawProcesses:[])
    .filter(p=>p && Number.isInteger(Number(p.pid)) && Number(p.pid)>0)
    .filter(p=>!normalizeDirPath(p.executablePath).includes('ms-playwright'))
    .map(p=>({
      pid:Number(p.pid),
      parentPid:Number(p.parentPid || 0),
      ramMB:Number.isFinite(Number(p.ramMB))?Number(p.ramMB):0,
      executablePath:String(p.executablePath || ''),
      commandLine:String(p.commandLine || ''),
      isMain:!/--type=/i.test(String(p.commandLine || '')),
      userDataDir:extractUserDataDir(p.commandLine),
      proxyArg:extractProxyArg(p.commandLine),
    }));

  const byPid=new Map(list.map(p=>[p.pid,p]));

  function findRoot(proc){
    let cur=proc;
    const seen=new Set([cur.pid]);
    while(cur.parentPid && byPid.has(cur.parentPid) && !seen.has(cur.parentPid)){
      seen.add(cur.parentPid);
      cur=byPid.get(cur.parentPid);
    }
    return cur;
  }

  const dedicatedByDir=new Map();
  const dedicatedById=new Map();
  const personal={
    open:false,
    pid:null,
    rootPids:[],
    ramMB:0,
    processCount:0,
    activeDirectories:[],
  };

  for(const proc of list){
    const root=findRoot(proc);
    const dir=root.userDataDir || proc.userDataDir || '';
    if(dir && isValidDedicatedDir(dir,{localAppData})){
      const normDir=normalizeDirPath(dir);
      const id=path.win32.basename(dir.replaceAll('/','\\'));
      let bucket=dedicatedByDir.get(normDir);
      if(!bucket){
        bucket={
          id,
          dataDir:dir,
          open:true,
          pid:null,
          rootPids:[],
          allPids:[],
          ramMB:0,
          processCount:0,
          sharedProcess:false,
          proxyArg:null,
          canClose:true,
        };
        dedicatedByDir.set(normDir,bucket);
        dedicatedById.set(id.toLowerCase(),bucket);
      }
      bucket.ramMB+=proc.ramMB;
      bucket.processCount+=1;
      bucket.allPids.push(proc.pid);
      if(proc.isMain){
        if(!bucket.rootPids.includes(proc.pid))bucket.rootPids.push(proc.pid);
        if(bucket.pid===null)bucket.pid=proc.pid;
        if(!bucket.proxyArg && proc.proxyArg)bucket.proxyArg=proc.proxyArg;
      }
    }else if(isPersonalChromeDir(dir,{localAppData})){
      personal.open=true;
      personal.ramMB+=proc.ramMB;
      personal.processCount+=1;
      if(proc.isMain){
        if(!personal.rootPids.includes(proc.pid))personal.rootPids.push(proc.pid);
        if(personal.pid===null)personal.pid=proc.pid;
      }
    }
  }

  for(const bucket of dedicatedByDir.values()){
    bucket.ramMB=Math.round(bucket.ramMB*10)/10;
    if(bucket.pid===null && bucket.allPids.length)bucket.pid=bucket.allPids[0];
  }
  personal.ramMB=Math.round(personal.ramMB*10)/10;
  if(personal.open){
    personal.activeDirectories=Array.isArray(personalActiveDirs)
      ?personalActiveDirs
      :readPersonalActiveDirectories({localAppData});
  }

  return {
    checkedAt:new Date().toISOString(),
    dedicatedByDir,
    dedicatedById,
    personalChrome:{
      open:personal.open,
      pid:personal.pid,
      ramMB:personal.ramMB,
      processCount:personal.processCount,
      activeDirectories:personal.activeDirectories,
    },
  };
}

export async function getChromeProcessSnapshot({fresh=false,localAppData=process.env.LOCALAPPDATA,queryFn=queryChromeProcesses}={}){
  const isDefaultCall=queryFn===queryChromeProcesses && localAppData===process.env.LOCALAPPDATA;
  if(isDefaultCall && !fresh && cachedSnapshot && (Date.now()-cachedAt)<CACHE_TTL_MS){
    return cachedSnapshot;
  }
  if(isDefaultCall && !fresh && inFlightQuery){
    return inFlightQuery;
  }
  const run=async()=>{
    const raw=await queryFn();
    const snap=summarizeChromeProcesses(raw,{localAppData});
    if(isDefaultCall){
      cachedSnapshot=snap;
      cachedAt=Date.now();
    }
    return snap;
  };
  if(isDefaultCall){
    inFlightQuery=run().finally(()=>{inFlightQuery=null;});
    return inFlightQuery;
  }
  return run();
}

async function defaultGracefulClose(pids){
  if(process.platform!=='win32' || !pids.length)return;
  const safe=pids.filter(n=>Number.isInteger(n) && n>4 && n!==process.pid);
  if(!safe.length)return;
  const list=safe.join(',');
  const ps=`foreach($id in @(${list})){ try{ $p=Get-Process -Id $id -ErrorAction SilentlyContinue; if($p -and $p.ProcessName -eq 'chrome'){ $null=$p.CloseMainWindow() } }catch{} }`;
  try{
    await execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,timeout:4000});
  }catch{}
}

async function defaultKillTree(pid){
  const num=Number(pid);
  if(!Number.isInteger(num) || num<=4 || num===process.pid)return false;
  if(process.platform==='win32'){
    try{
      await execFileAsync('taskkill.exe',['/PID',String(num),'/T','/F'],{windowsHide:true,timeout:6000});
      return true;
    }catch{
      return false;
    }
  }
  try{process.kill(num,'SIGTERM');return true;}catch{return false;}
}

export async function closeDedicatedChrome(dataDir,{
  localAppData=process.env.LOCALAPPDATA,
  queryFn=queryChromeProcesses,
  gracefulCloseFn=defaultGracefulClose,
  killTreeFn=defaultKillTree,
  sleepFn=delay,
  gracefulTimeoutMs=2500,
}={}){
  const personalRefusal=()=>Object.assign(
    Error('Không thể tự đóng hồ sơ Chrome cá nhân của PC vì mọi hồ sơ cá nhân dùng chung một tiến trình Google\\Chrome\\User Data — đóng tự động sẽ tắt toàn bộ tab cá nhân đang mở của bạn. Hãy tự đóng cửa sổ đó trực tiếp trên Chrome.'),
    {status:403},
  );
  if(!dataDir || isPersonalChromeDir(dataDir,{localAppData}))throw personalRefusal();
  if(!isValidDedicatedDir(dataDir,{localAppData})){
    throw Object.assign(Error('Thư mục hồ sơ Chrome không nằm trong vùng Chrome riêng của Abyss Studio.'),{status:403});
  }
  const base=channelChromeRoot({localAppData});
  if(fs.existsSync(dataDir)){
    const baseReal=fs.realpathSync(base);
    const targetReal=fs.realpathSync(dataDir);
    const rel=path.relative(baseReal,targetReal);
    if(!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep) ||
       rel.toLowerCase().startsWith('pc-chrome-') || RESERVED_DEDICATED_DIRS.has(rel.toLowerCase())){
      throw Object.assign(Error('Đường dẫn thực tế của hồ sơ Chrome riêng không hợp lệ.'),{status:403});
    }
  }

  invalidateChromeProcessCache();
  const normTarget=normalizeDirPath(dataDir);
  const before=summarizeChromeProcesses(await queryFn(),{localAppData});
  const entry=before.dedicatedByDir.get(normTarget);
  if(!entry){
    return {closed:false,alreadyClosed:true,closedPid:null,freedRamMB:0};
  }

  const targetPids=entry.rootPids.length?entry.rootPids:[entry.pid].filter(Boolean);
  await gracefulCloseFn(targetPids);

  const deadline=Date.now()+Math.max(200,gracefulTimeoutMs);
  let remaining=entry;
  while(Date.now()<deadline){
    await sleepFn(250);
    const mid=summarizeChromeProcesses(await queryFn(),{localAppData});
    remaining=mid.dedicatedByDir.get(normTarget);
    if(!remaining)break;
  }

  if(remaining){
    const forcePids=remaining.rootPids.length?remaining.rootPids:remaining.allPids;
    for(const pid of forcePids){
      await killTreeFn(pid);
    }
    await sleepFn(150);
  }

  invalidateChromeProcessCache();
  return {
    closed:true,
    alreadyClosed:false,
    closedPid:entry.pid,
    freedRamMB:entry.ramMB,
  };
}
