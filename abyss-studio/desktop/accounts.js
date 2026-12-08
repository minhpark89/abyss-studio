import {accountBadge,accountControls,accountWarning,mountAccountActions,mountAddAccount} from '../public/muse-accounts.js';
const panel=document.querySelector('#accounts'),warning=document.querySelector('#session-warning');
const notice=text=>{document.querySelector('#account-result').textContent=text;};
let request=0,signature=null;

const mainMenu=document.querySelector('#main-menu');
mainMenu.onclick=async()=>{
 mainMenu.disabled=true;
 try{await perform('open-main-menu');}
 catch(error){notice(error.message);}
 finally{mainMenu.disabled=false;}
};

async function perform(action,input){
 const r=await window.abyssAccounts.perform(action,input);
 if(r.error)throw Error(r.error);
 return r.value;
}
async function refresh(){
 const current=++request;
 try{
  const accounts=await perform('list');
  if(current!==request)return;
  const key=JSON.stringify(accounts);
  if(signature===key)return;
  signature=key;
  warning.textContent=accountWarning(accounts);warning.hidden=!warning.textContent;
  panel.replaceChildren();
  for(const a of accounts){
   const article=document.createElement('article');article.className='card api-account';
   article.innerHTML='<div class="section-heading"><h3></h3>'+accountBadge(a)+'</div>'+accountControls(a);
   article.querySelector('h3').textContent=a.label;panel.append(article);
  }
  if(!accounts.length)panel.textContent='Chưa có tài khoản Muse. Chọn “Thêm tài khoản Muse” để kết nối.';
 }catch(error){
  if(current!==request)return;
  signature=null;warning.hidden=false;warning.textContent='Chưa đọc được trạng thái phiên. '+error.message;
  panel.textContent='Đang chờ kết nối lại với Muse API…';
 }
}
mountAccountActions(panel,perform,refresh,notice);
mountAddAccount(panel,perform,refresh);
refresh();setInterval(()=>{if(!document.hidden)refresh();},3000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
