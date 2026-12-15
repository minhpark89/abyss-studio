// Long-running desktop sessions may still serve the catalogue format for D episodes only.
export async function packagedSeries() {
  const res = await fetch('/production/visual-lab/fieldnotes-series.json', {cache:'no-cache'});
  if (!res.ok) throw Error('Chưa đọc được danh mục phim theo seri.');
  return res.json();
}

// Standalone review documents get the app's toolbar when opened from a channel screen.
export function reviewPath(value) {
  return typeof value === 'string' && /^\/production\/(?:episodes|channels|visual-lab)\/(?:[\w-]+\/)+[\w.-]+\.html$/.test(value) ? value : null;
}

export function reviewRoomHref(file, channel) {
  if (!reviewPath(file)) return file;
  const home = new URL('/', location.origin);
  if (channel) home.searchParams.set('workspace', channel);
  home.searchParams.set('from', location.pathname + location.search + location.hash);
  home.hash = 'watch=' + file;
  return home.pathname + home.search + home.hash;
}

export function renderActions(file,notify) {
  const group = document.createElement('span');
  group.className = 'render-actions';
  for (const [action,label] of [['reveal','Hiện trong thư mục'],['path','Chép đường dẫn MP4']]) {
    const button = document.createElement('button');
    button.type = 'button';button.className='quiet';button.textContent=label;
    button.onclick = async () => {
      button.disabled=true;
      try {
        const res=await fetch('/api/studio/render-file',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({file,action})});
        const result=await res.json();
        if (!res.ok) throw Error(result.error);
        if (action==='reveal') notify(result.path);
        else {
          try {await navigator.clipboard.writeText(result.path);notify('Đã chép đường dẫn MP4.');}
          catch {notify(result.path);}
        }
      } catch(e){notify(e.message);}
      finally {button.disabled=false;}
    };
    group.append(button);
  }
  return group;
}
