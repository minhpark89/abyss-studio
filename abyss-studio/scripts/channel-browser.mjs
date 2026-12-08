import {withChannelPage, openChannelLogin} from '../lib/channel-browser.js';

const [channel, action = 'app'] = process.argv.slice(2);
try {
  if (!channel || !['app', 'studio', 'login'].includes(action))
    throw Error('Dùng channel-browser.mjs <mã-kênh> [app|studio|login].');
  if (action === 'login') {
    await openChannelLogin(channel);
    console.log('Đăng nhập vào hồ sơ vận hành của ' + channel + ' rồi đóng cửa sổ này.');
  } else {
    const name = await withChannelPage(channel, action, page => action === 'app'
      ? page.locator('#channel-name').innerText() : page.title());
    console.log(JSON.stringify({channel, surface:action, headless:true, name}));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
