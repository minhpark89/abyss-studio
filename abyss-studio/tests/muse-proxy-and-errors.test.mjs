import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseMuseProxyInput,classifyMuseRegion} from '../lib/muse-proxy.js';
import {createJobService} from '../lib/muse-api-jobs.js';

test('parseMuseProxyInput supports Webshare host:port:user:pass and standard HTTP URLs', () => {
  const ws = parseMuseProxyInput('64.137.10.153:5803:alice:s3cr3t');
  assert.equal(ws.empty, false);
  assert.equal(ws.url, 'http://alice:s3cr3t@64.137.10.153:5803');
  assert.equal(ws.masked, 'http://***@64.137.10.153:5803');
  assert.equal(ws.hasAuth, true);

  const std = parseMuseProxyInput('http://user:pass@1.2.3.4:8080');
  assert.equal(std.url, 'http://user:pass@1.2.3.4:8080');
  assert.equal(std.masked, 'http://***@1.2.3.4:8080');

  const noAuth = parseMuseProxyInput('10.0.0.2:3128');
  assert.equal(noAuth.url, 'http://10.0.0.2:3128');
  assert.equal(noAuth.hasAuth, false);

  assert.throws(() => parseMuseProxyInput('socks5://u:p@1.2.3.4:1080'), /HTTP/i);
  assert.throws(() => parseMuseProxyInput('http://a:b@1.2.3.4:8080\nEVIL=1'), /xuống dòng/i);
});

test('classifyMuseRegion flags EU and VN while approving US', () => {
  assert.equal(classifyMuseRegion('US').verdict, 'ok');
  assert.equal(classifyMuseRegion('SG').verdict, 'ok');
  assert.equal(classifyMuseRegion('DE').verdict, 'blocked_eu');
  assert.equal(classifyMuseRegion('NL').verdict, 'blocked_eu');
  assert.equal(classifyMuseRegion('VN').verdict, 'blocked_region');
});

test('muse-api-jobs separates EU unavailable, region block, 24h quota, and Muse v2 ratios/durations', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-muse-v2-'));
  try {
    const remoteTasks = [
      {id: 'task_eu1', kind: 'video', status: 'failed', error: 'muse.ai did not assign a VM (status=unavailable)'},
      {id: 'task_reg1', kind: 'video', status: 'failed', error: '模型未生成媒体，仅返回文本：这次没能生成视频：当前账号所在国家/地区不提供视频生成功能'},
      {id: 'task_quo1', kind: 'video', status: 'failed', error: '模型未生成媒体，仅返回文本：视频生成已达到过去24小时的限额，请稍后再试'},
      {id: 'task_txt1', kind: 'video', status: 'failed', error: '模型未生成媒体，仅返回文本：正在全新生成中...'},
    ];
    const svc = createJobService({
      directory: dir,
      request: async () => ({tasks: remoteTasks}),
      readState: () => ({episodes: []}),
    });
    const draft = svc.draft({episode: 'lab', prompt: 'Ocean waves at dusk 21:9 test clip', aspect_ratio: '21:9', duration: 18});
    assert.equal(draft.aspect_ratio, '21:9');
    const snap = await svc.snapshot(true);
    const byId = Object.fromEntries(snap.tasks.map(t => [t.id, t]));
    assert.match(byId.task_eu1.error, /EU/i);
    assert.match(byId.task_reg1.error, /chặn khu vực/i);
    assert.match(byId.task_quo1.error, /hạn mức 24h/i);
    assert.match(byId.task_txt1.error, /chỉ trả lời chữ/i);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
