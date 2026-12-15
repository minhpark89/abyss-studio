// A room can also be opened directly by an archived link or in its own desktop window.
window.addEventListener('DOMContentLoaded', () => {
  if (window !== window.top || location.protocol !== 'http:' || location.hostname !== '127.0.0.1') return;
  if (!/^\/production\/(?:episodes|channels|visual-lab)\/.+\.html$/.test(location.pathname)) return;
  if (document.querySelector('[data-review-home], a[href="/#channels"]')) return;

  const bar = document.createElement('nav');
  bar.dataset.reviewHome = '';
  bar.setAttribute('aria-label', 'Điều hướng Abyss Studio');
  bar.lang = 'vi';
  bar.style.cssText = 'position:sticky;top:0;z-index:1000;display:block;width:100%;margin:0;padding:0;background:#101a1d;border-bottom:1px solid #3c4d4f';
  const home = document.createElement('a');
  home.textContent = '← Về màn hình chính';
  home.href = new URL('/#channels', location.origin).href;
  home.style.cssText = 'display:inline-block;padding:10px 20px;color:#a6dee2;font:600 16px/1.5 "Segoe UI",sans-serif;text-decoration:underline';
  bar.append(home);
  document.body.prepend(bar);
});
