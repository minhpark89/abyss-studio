/* Per-Channel Distinct Workflow Manager, Optimization Proposal Synthesizer,
 * 5-Channel Portfolio Matrix & Semi-Auto 2-Gate Autopilot Engine (100% Windows native, 0 USD). */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {codeRoot, dataRoot, data, production} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {loadChannelWorkflow, listChannelWorkflows, parseWorkflowMarkdown} from './workflow-spec.js';
import {compileChannelGrowth, listGrowthPlans} from './growth-compiler.js';
import {consolidateChannelMemory} from './autodream.js';
import {runRobloxHeadlessCI} from './content-multiplier.js';
import {checklistStore} from './episode-checklist.js';
import {channelBoard} from './channel-board.js';
import {channelManager, createChannelManager, CHANNEL_TEMPLATES} from './channel-manager.js';
import {youtubeStatus} from './youtube-dashboard.js';
import {studioBus} from './event-bus.js';

const VALID_MODES = new Set(['manual', 'semi_auto', 'overnight_pilot']);

const ENGINE_CHECKS = {
  'abyss-fieldnotes': {
    label: 'Forensic 2.5D Canvas + Packaging Lab (Khoa học biển sâu US)',
    requiredRules: [
      {id: 'packaging-gate0', regex: /packaging_lab\.py/i, stage: 'packaging_gate0', title: 'Cổng Gate 0 Packaging Lab (5 Tiêu đề + 3 Bìa Test & Compare)', rule: 'Chạy `engine-fieldnotes/packaging_lab.py` trước mọi render: khóa 5 tiêu đề (`42–55` ký tự, trần `58`), 3 bìa Test & Compare (pHash `>=18/64`, WCAG `>=7:1` ở `160×90`) và Script Retention QA (cấm spoil trước `65%`).'},
      {id: 'voice-v2-qa', regex: /voice_qa\.py/i, stage: 'media_and_voice', title: 'Cổng Voice Cảm Xúc v2 & Âm thanh -14.0 LUFS', rule: 'Chạy `scripts/voice_qa.py` đạt `>= 85/100`, `LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`, `0` digital-zero (nền hydrophone SciPy) và `0` hơi thở giả.'},
      {id: 'full-bleed', regex: /full-bleed|x=-300/i, stage: 'scene_render', title: 'Khóa chuẩn 2D/2.5D Full-Bleed x=-300..2220', rule: 'Bắt buộc kiểm full-bleed `x=-300..2220`, `y=1080..1300` sau biến đổi camera, bảng màu tối forensic (`#02080E`/`#ECE5D1`/`#E50914`), 0% 3D nhựa và không hở viền đen đáy.'},
      {id: 'verify-master', regex: /verify_master\.py/i, stage: 'qa_funnel', title: 'Cổng Verify Master 10-Gate (Direct RGBA-to-NVENC + Playback)', rule: 'Chạy `engine-fieldnotes/verify_master.py` kiểm đủ 10 cổng (stream spec, -14 LUFS, cadence <=5s, 0 đường dẫn ngoài, Copyright Firewall, contact sheet và phát thật Chromium 0 khung rớt).'},
      {id: 'en-us-gate', regex: /check-release-language/i, stage: 'qa_funnel', title: 'Cổng kiểm ngôn ngữ en-US bắt buộc', rule: 'Chạy `check-release-language.py` và kiểm khung hình thực để bảo đảm 100% en-US, không lọt chữ Việt.'},
    ],
  },
  'weather-casebook': {
    label: 'Weather 2.5D Hybrid Canvas + Packaging Lab (Tài liệu Thời tiết Mỹ WC)',
    requiredRules: [
      {id: 'packaging-gate0', regex: /packaging_lab\.py/i, stage: 'packaging_gate0', title: 'Cổng Gate 0 Packaging Lab (5 Tiêu đề + 3 Bìa Test & Compare)', rule: 'Chạy `engine-weather/packaging_lab.py` trước mọi render: khóa 5 tiêu đề (`42–55` ký tự, trần `58`), 3 bìa Test & Compare (`storm-charcoal` / `radar-aerial-split` / `survival-blueprint`, pHash `>=18/64`, WCAG `>=7:1` ở `160×90`) và Script Retention QA (cấm spoil trước `65%`).'},
      {id: 'voice-v2-qa', regex: /voice_qa\.py/i, stage: 'media_and_voice', title: 'Cổng Voice Cảm Xúc v2 & Âm thanh -14.0 LUFS', rule: 'Chạy `scripts/voice_qa.py` đạt `>= 85/100`, `LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`, `0` digital-zero và `0` hơi thở giả (dùng 5 hồ sơ cảm xúc khí tượng).'},
      {id: 'hybrid-25d-muse-cap', regex: /(?:muse.*(?:<=|≤)\s*6|(?:<=|≤)\s*6\s*.*muse|doppler|usda|nist|weather-25d-canvas)/i, stage: 'scene_render', title: 'Khóa chuẩn Hybrid 2.5D Doppler/USDA/NIST & trần <= 6 take Muse', rule: 'Dựng bằng `weather-25d-canvas` kết hợp dữ liệu thực NOAA/NEXRAD Doppler, USDA NAIP, NIST/NCSTAR, USGS và giới hạn tối đa `<= 6` take Muse mỗi tập (không dùng nhãn AI trên góc hình từ WC004+).'},
      {id: 'verify-master', regex: /verify_master\.py/i, stage: 'qa_funnel', title: 'Cổng Verify Master 10-Gate (Direct RGBA-to-NVENC + Playback)', rule: 'Chạy `engine-weather/verify_master.py` kiểm đủ 10 cổng (stream spec, -14.0 LUFS, cadence, 0 đường dẫn ngoài, Copyright Firewall, contact sheet và phát thật Chromium 0 khung rớt).'},
      {id: 'en-us-gate', regex: /check-release-language/i, stage: 'qa_funnel', title: 'Cổng kiểm ngôn ngữ en-US bắt buộc', rule: 'Chạy `check-release-language.py` và kiểm khung hình thực để bảo đảm 100% en-US, không lọt chữ Việt hay nhãn mã tập/AI.'},
    ],
  },
  'second-bell': {
    label: 'Phim ngắn Kịch tính Muse 4 bước (SB)',
    requiredRules: [
      {id: 'eyeline-sheet', regex: /trục nhìn|eye-?line|hồ sơ nhân vật/i, stage: 'brief_hook', title: 'Khóa trục nhìn & hồ sơ nhân vật trước khi tạo take', rule: 'Chốt nhịp lật, trục nhìn (eye-line) và character sheet đồng nhất trước khi gửi lô Muse API.'},
      {id: 'muse-502', regex: /502|biên nhận|reconcile/i, stage: 'scene_render', title: 'Bảo vệ biên nhận Muse khi gặp 502', rule: 'Luôn dùng biên nhận idempotent nền và đối chiếu (reconcile) biên nhận cũ trước khi gửi lại khi gặp HTTP 502.'},
    ],
  },
  'pip-and-plunk': {
    label: 'Hoạt hình Mô phỏng 2D / Video Factory (PP)',
    requiredRules: [
      {id: 'motion-hook', regex: /frame 1|giây đầu|chuyển động/i, stage: 'brief_hook', title: 'Mở chuyển động ngay từ khung hình đầu', rule: 'Bắt đầu ngay bằng chuyển động vật lý/quy luật leo thang trong 2 giây đầu với điều kiện thắng/vỡ rõ ràng.'},
      {id: 'factory-trace', regex: /execution_trace|repo|mượt/i, stage: 'qa_funnel', title: 'Lưu execution_trace và kiểm độ mượt 60fps', rule: 'Kiểm không có khung hình đứng yên ngoài ý muốn và ghi `execution_trace.json` khi dựng qua `codex-video-factory`.'},
    ],
  },
  'robolox': {
    label: 'Phim 3D Roblox Director 60fps (RB · PC 24/7)',
    requiredRules: [
      {id: 'roblox-ci', regex: /roblox_headless_ci/i, stage: 'qa_funnel', title: 'Chạy Roblox Headless CI trước mỗi lượt render', rule: 'Chạy `python -X utf8 abyss-studio/scripts/roblox_headless_ci.py` (CPU <1s) kiểm cân bằng Lua/JSON trước khi mở Roblox Studio.'},
      {id: 'cas-handoff', regex: /universal-handoff|CAS/i, stage: 'qa_funnel', title: 'Bàn giao bản duyệt qua SHA-256 CAS thay ZIP', rule: 'Đẩy bản duyệt từ PC 24/7 qua `universal-handoff.py push` để Laptop kéo bản review nhẹ tức thì qua Tailscale.'},
    ],
  },
  'drama-action': {
    label: 'Neo-Noir 2.5D Action Thriller + Packaging Lab (Drama & Action DA)',
    requiredRules: [
      {id: 'packaging-gate0', regex: /packaging_lab\.py/i, stage: 'packaging_gate0', title: 'Cổng Gate 0 Packaging Lab (5 Tiêu đề <=55ch + 3 Bìa Noir Test & Compare)', rule: 'Chạy `engine-drama/packaging_lab.py` trước mọi render: khóa 5 tiêu đề (`42–55` ký tự, trần `58`), 3 bìa Test & Compare (`noir-crimson` / `cctv-split` / `tactical-blueprint`, 0 hộp chữ, pHash `>=18/64`, WCAG `>=7:1` ở `160×90`) và Script Retention QA (cấm spoil trước `65%`).'},
      {id: 'voice-v2-qa', regex: /voice_qa\.py/i, stage: 'media_and_voice', title: 'Cổng Voice Cảm Xúc v2 & Âm thanh -14.0 LUFS', rule: 'Chạy `scripts/voice_qa.py` đạt `>= 85/100`, `LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`, `0` digital-zero và `0` hơi thở giả (5 hồ sơ cảm xúc thriller/action + 6 SFX SciPy khóa khung `0.00ms`).'},
      {id: 'hybrid-25d-muse-cap', regex: /(?:muse.*(?:<=|≤)\s*6|(?:<=|≤)\s*6\s*.*muse|drama-25d-canvas|noir_panel_25d)/i, stage: 'scene_render', title: 'Khóa chuẩn Hybrid Neo-Noir 2.5D & trần <= 6 Hero Muse Takes', rule: 'Dựng bằng `drama-25d-canvas` kết hợp 8 nguyên thủy Neo-Noir 2.5D, giới hạn cứng `<= 6` take Muse gốc mới/tập (tự fallback 2.5D khi Muse offline) và 0 nhãn AI/mã tập trên khung hình.'},
      {id: 'verify-master', regex: /verify_master\.py/i, stage: 'qa_funnel', title: 'Cổng Verify Master 10-Gate (Direct RGBA-to-NVENC + Playback)', rule: 'Chạy `engine-drama/verify_master.py` kiểm đủ 10 cổng (stream spec, -14.0 LUFS, cadence <=5s, 0 đường dẫn ngoài, Copyright Firewall, End-Screen `#050608` nửa phải sạch và phát thật Chromium 0 khung rớt).'},
      {id: 'en-us-gate', regex: /check-release-language/i, stage: 'qa_funnel', title: 'Cổng kiểm ngôn ngữ en-US bắt buộc', rule: 'Chạy `check-release-language.py` và kiểm khung hình thực để bảo đảm 100% en-US, không lọt chữ Việt hay mã tập `DA01`/nhãn AI.'},
    ],
  },
};

function readJSON(fp, fallback = null) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}

function listChannelSlugs(baseProduction = production) {
  const dir = path.join(baseProduction, 'channels');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, {withFileTypes: true})
    .filter(e => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'checkpoint.json')))
    .map(e => e.name)
    .sort();
}

function defaultChannelConfig(slug, wf) {
  return {
    channel: slug,
    mode: 'semi_auto', // Default per owner lock: Auto Radar -> Draft Brief/Hook -> Gate 1 HITL -> Auto Render/QA -> Gate 2 HITL
    daily_radar_enabled: true,
    daily_hour_vn: '07:30',
    auto_compile_growth: true,
    auto_consolidate_memory: true,
    max_daily_proposals: 1,
    min_breakout_score: 65,
    engine: wf?.engine || 'doc-2d-3d',
    updated_at: null,
  };
}

export function createChannelAutopilot({
  baseDataRoot = dataRoot,
  baseData = data,
  baseProduction = production,
  radar = null,
  fleetHub = null,
  symphonyDaemon = null,
  checklists = checklistStore,
  board = channelBoard,
  manager = null,
} = {}) {
  const rootDir = path.join(baseData, 'autopilot');
  const configFile = path.join(rootDir, 'config.json');
  const lastCycleFile = path.join(rootDir, 'last-cycle.json');
  const optDir = path.join(rootDir, 'optimizations');
  const backupsDir = path.join(rootDir, 'workflow-backups');
  const chMgr = manager || (baseData === data && baseProduction === production && board === channelBoard
    ? channelManager
    : createChannelManager({baseDataRoot, baseData, baseProduction, board}));

  function listActiveSlugs() {
    return listChannelSlugs(baseProduction).filter(slug => !chMgr.isChannelHiddenOrArchived(slug));
  }

  function loadAllConfigs() {
    const saved = readJSON(configFile, {schema: 1, channels: {}}) || {schema: 1, channels: {}};
    const slugs = listActiveSlugs();
    const out = {};
    for (const slug of slugs) {
      const wf = loadChannelWorkflow(slug, baseProduction);
      out[slug] = {
        ...defaultChannelConfig(slug, wf),
        ...(saved.channels?.[slug] || {}),
        channel: slug,
        engine: wf.engine,
      };
    }
    return out;
  }

  function saveChannelConfig(slug, patch = {}) {
    if (!/^[a-z0-9-]+$/.test(slug || '')) {
      throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
    }
    const wf = loadChannelWorkflow(slug, baseProduction);
    const saved = readJSON(configFile, {schema: 1, channels: {}}) || {schema: 1, channels: {}};
    if (!saved.channels || typeof saved.channels !== 'object') saved.channels = {};
    const current = {...defaultChannelConfig(slug, wf), ...(saved.channels[slug] || {})};
    const nextMode = patch.mode !== undefined ? String(patch.mode).trim() : current.mode;
    if (!VALID_MODES.has(nextMode)) {
      throw Object.assign(new Error('Chế độ autopilot phải là manual, semi_auto hoặc overnight_pilot.'), {status: 400});
    }
    const next = {
      ...current,
      mode: nextMode,
      daily_radar_enabled: patch.daily_radar_enabled !== undefined ? Boolean(patch.daily_radar_enabled) : current.daily_radar_enabled,
      auto_compile_growth: patch.auto_compile_growth !== undefined ? Boolean(patch.auto_compile_growth) : current.auto_compile_growth,
      auto_consolidate_memory: patch.auto_consolidate_memory !== undefined ? Boolean(patch.auto_consolidate_memory) : current.auto_consolidate_memory,
      daily_hour_vn: typeof patch.daily_hour_vn === 'string' && /^\d{2}:\d{2}$/.test(patch.daily_hour_vn) ? patch.daily_hour_vn : current.daily_hour_vn,
      max_daily_proposals: patch.max_daily_proposals !== undefined ? Math.max(0, Math.min(3, Number(patch.max_daily_proposals) || 0)) : current.max_daily_proposals,
      min_breakout_score: patch.min_breakout_score !== undefined ? Math.max(40, Math.min(95, Number(patch.min_breakout_score) || 65)) : current.min_breakout_score,
      engine: wf.engine,
      updated_at: new Date().toISOString(),
    };
    saved.channels[slug] = next;
    saved.updated_at = next.updated_at;
    atomicWriteJSON(configFile, saved);
    try { studioBus.emit('autopilot.changed', {channel: slug, mode: next.mode}); } catch {}
    return {ok: true, config: next};
  }

  function getWorkflowDocument(slug) {
    if (!/^[a-z0-9-]+$/.test(slug || '')) throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
    const wfPath = path.join(baseProduction, 'channels', slug, 'WORKFLOW.md');
    const raw = fs.existsSync(wfPath) ? fs.readFileSync(wfPath, 'utf8') : '';
    const parsed = loadChannelWorkflow(slug, baseProduction);
    const cfg = loadAllConfigs()[slug] || defaultChannelConfig(slug, parsed);
    const optDoc = readJSON(path.join(optDir, `${slug}.json`), {items: []}) || {items: []};
    return {
      channel: slug,
      exists: fs.existsSync(wfPath),
      path: path.relative(baseDataRoot, wfPath).replace(/\\/g, '/'),
      engine_label: ENGINE_CHECKS[slug]?.label || parsed.engine,
      spec: parsed,
      raw,
      config: cfg,
      optimizations: optDoc.items || [],
      optimizations_at: optDoc.generated_at || null,
    };
  }

  function saveWorkflowDocument(slug, content) {
    if (!/^[a-z0-9-]+$/.test(slug || '')) throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
    const text = String(content || '').trim();
    if (!text || text.length > 64000) throw Object.assign(new Error('Nội dung WORKFLOW.md không hợp lệ.'), {status: 400});
    const parsed = parseWorkflowMarkdown(text, slug);
    if (!parsed.engine) throw Object.assign(new Error('Thiếu trường engine trong WORKFLOW.md.'), {status: 400});
    const wfPath = path.join(baseProduction, 'channels', slug, 'WORKFLOW.md');
    fs.mkdirSync(path.dirname(wfPath), {recursive: true});
    if (fs.existsSync(wfPath)) {
      fs.mkdirSync(backupsDir, {recursive: true});
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(wfPath, path.join(backupsDir, `${slug}-${stamp}.md`));
    }
    const tmp = wfPath + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, text + '\n', 'utf8');
    fs.renameSync(tmp, wfPath);
    try {
      studioBus.emit('autopilot.changed', {channel: slug, reason: 'workflow_saved'});
      studioBus.emit('daemon.changed', {channel: slug, kind: 'workflow_saved'});
    } catch {}
    return {ok: true, channel: slug, spec: loadChannelWorkflow(slug, baseProduction)};
  }

  function makeOptId(channel, key) {
    return createHash('sha256').update(`${channel}:${key}`).digest('hex').slice(0, 10);
  }

  async function synthesizeOptimizations(slug) {
    if (!/^[a-z0-9-]+$/.test(slug || '')) throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
    const wfDoc = getWorkflowDocument(slug);
    const wfRaw = wfDoc.raw || '';
    const existingDoc = readJSON(path.join(optDir, `${slug}.json`), {items: []}) || {items: []};
    const prevById = new Map((existingDoc.items || []).map(it => [it.id, it]));
    const proposals = [];

    const pushProp = ({key, target_stage, impact, source, title, rationale, workflow_rule}) => {
      const id = makeOptId(slug, key);
      const prev = prevById.get(id);
      const alreadyInWf = workflow_rule && wfRaw.includes(workflow_rule.slice(0, 48));
      proposals.push({
        id,
        channel: slug,
        target_stage,
        impact,
        source,
        title,
        rationale,
        workflow_rule,
        status: alreadyInWf ? 'applied' : (prev?.status || 'pending'),
        applied_at: prev?.applied_at || null,
      });
    };

    // 1. Engine-specific mandatory discipline checks (distinct per channel!)
    const engineProfile = ENGINE_CHECKS[slug];
    if (engineProfile) {
      for (const req of engineProfile.requiredRules) {
        if (!req.regex.test(wfRaw)) {
          pushProp({
            key: `engine:${req.id}`,
            target_stage: req.stage,
            impact: 'high',
            source: 'workflow-audit',
            title: req.title,
            rationale: `Quy trình đặc thù của ${engineProfile.label} chưa khóa rõ nguyên tắc này trong WORKFLOW.md.`,
            workflow_rule: req.rule,
          });
        }
      }
    }

    // 2. Growth Compiler GEPA Pareto & Thompson Sampling Packaging directives
    const growthPlan = readJSON(path.join(baseData, 'growth', `${slug}-evolution-plan.json`), null);
    if (growthPlan) {
      const bandit = growthPlan.packaging_bandit || {};
      if (bandit.exploit_best) {
        pushProp({
          key: `bandit:${bandit.exploit_best}`,
          target_stage: 'brief_hook',
          impact: 'high',
          source: 'growth-compiler',
          title: `Ưu tiên khuôn bao bì thắng thế: ${bandit.exploit_best}`,
          rationale: `Growth Compiler (${growthPlan.public_videos_analyzed || 0} video công khai, trung vị ${growthPlan.median_views || 0} lượt) xác định '${bandit.exploit_best}' đang dẫn đầu điểm chống clickbait; thử nghiệm song song '${bandit.thompson_pick || bandit.exploit_best}'.`,
          workflow_rule: `Ưu tiên khuôn bìa/tiêu đề '${bandit.exploit_best}' cho tập mới (và tạo thêm 1 biến thể thử nghiệm '${bandit.thompson_pick || bandit.exploit_best}') với điều kiện khớp nội dung 30 giây đầu.`,
        });
      }
      for (const dir of (growthPlan.gepa_pareto_directives || []).slice(0, 2)) {
        if (!dir?.mutation) continue;
        pushProp({
          key: `gepa:${dir.target_stage}:${dir.mutation.slice(0, 40)}`,
          target_stage: dir.target_stage || 'brief_hook',
          impact: 'medium',
          source: 'gepa-pareto',
          title: `Tối ưu chặng ${dir.target_stage || 'brief_hook'} theo dữ liệu kênh`,
          rationale: dir.evidence || 'Đề xuất tiến hóa từ Growth Compiler (0 USD).',
          workflow_rule: dir.mutation,
        });
      }
    } else {
      pushProp({
        key: 'growth:bootstrap',
        target_stage: 'brief_hook',
        impact: 'medium',
        source: 'growth-compiler',
        title: 'Chạy Growth Compiler lần đầu cho kênh',
        rationale: 'Chưa có kế hoạch tăng trưởng cho kênh này. Chạy Growth Compiler (0 USD) để tính trung vị, outlier và Packaging Bandit.',
        workflow_rule: 'Đọc kế hoạch Growth Compiler (`data/growth/' + slug + '-growth-plan.json`) trước khi chốt tiêu đề và bìa ở Gate 1.',
      });
    }

    // 3. Daily Radar breakout opportunity integration
    const radarLatest = radar ? radar.getLatest(slug) : null;
    const topKey = (radarLatest?.data?.keys || []).find(k => !k.covered_already);
    if (topKey && topKey.opportunity_score >= 65) {
      pushProp({
        key: `radar:${topKey.key_id}`,
        target_stage: 'brief_hook',
        impact: topKey.opportunity_score >= 74 ? 'high' : 'medium',
        source: 'daily-radar',
        title: `Tập trung góc nổi bật hôm nay: "${topKey.keyword}" (${topKey.opportunity_score}/100)`,
        rationale: `Daily Radar (${radarLatest.day}) chấm ${topKey.opportunity_score}/100 (${topKey.velocity_tag}) — chưa bị trùng tập đã làm.`,
        workflow_rule: `Đưa key ưu tiên "${topKey.keyword}" vào vòng tuyển chọn Brief kế tiếp với góc hook: ${topKey.hook_angle}`,
      });
    }

    // 4. Channel-specific runtime check: Roblox Headless CI for robolox
    if (slug === 'robolox') {
      try {
        const ci = await runRobloxHeadlessCI();
        if (!ci.passed && (ci.issues || []).length) {
          pushProp({
            key: `roblox-ci:${ci.issues[0].slice(0, 32)}`,
            target_stage: 'scene_render',
            impact: 'high',
            source: 'roblox-headless-ci',
            title: `Khắc phục ${ci.issues.length} lỗi Lua/JSON Roblox Director`,
            rationale: ci.issues.slice(0, 2).join(' | '),
            workflow_rule: 'Bắt buộc sửa sạch toàn bộ cảnh báo từ `roblox_headless_ci.py` trước khi render trên PC 24/7.',
          });
        }
      } catch {}
    }

    // 5. MEMORY.md freshness check
    const memPath = path.join(baseProduction, 'channels', slug, 'MEMORY.md');
    if (!fs.existsSync(memPath)) {
      pushProp({
        key: 'memory:missing',
        target_stage: 'brief_hook',
        impact: 'medium',
        source: 'autodream',
        title: 'Khởi tạo MEMORY.md gọn để giảm 80% token mở phiên',
        rationale: 'Kênh chưa có MEMORY.md nén từ AutoDream.',
        workflow_rule: 'Đọc `MEMORY.md` trước khi tra `CHECKPOINT.md` lịch sử để giữ ngữ cảnh khởi đầu gọn.',
      });
    }

    const out = {
      schema: 1,
      channel: slug,
      generated_at: new Date().toISOString(),
      pending_count: proposals.filter(p => p.status === 'pending').length,
      items: proposals,
    };
    atomicWriteJSON(path.join(optDir, `${slug}.json`), out);
    try { studioBus.emit('autopilot.changed', {channel: slug, reason: 'optimizations_synthesized', pending: out.pending_count}); } catch {}
    return out;
  }

  async function applyOptimization(slug, optId) {
    const optPath = path.join(optDir, `${slug}.json`);
    const doc = readJSON(optPath, null);
    if (!doc) throw Object.assign(new Error('Chưa có danh sách đề xuất tối ưu cho kênh này.'), {status: 404});
    const item = (doc.items || []).find(i => i.id === optId);
    if (!item) throw Object.assign(new Error('Không tìm thấy mã đề xuất tối ưu.'), {status: 404});
    if (item.status === 'applied') return {ok: true, already_applied: true, item};

    const wfDoc = getWorkflowDocument(slug);
    let raw = wfDoc.raw || `---\nchannel: ${slug}\nengine: ${wfDoc.spec.engine}\n---\n`;
    const stageHeader = `## Stage: ${item.target_stage || 'brief_hook'}`;
    const bullet = `- [Auto-Opt ${new Date().toISOString().slice(0, 10)}] ${item.workflow_rule}`;
    const idx = raw.indexOf(stageHeader);
    if (idx >= 0) {
      const afterHeader = raw.indexOf('\n', idx);
      const nextStage = afterHeader >= 0 ? raw.indexOf('\n## Stage:', afterHeader + 1) : -1;
      if (nextStage >= 0) {
        raw = raw.slice(0, nextStage).trimEnd() + '\n' + bullet + '\n\n' + raw.slice(nextStage + 1);
      } else {
        raw = raw.trimEnd() + '\n' + bullet + '\n';
      }
    } else {
      raw = raw.trimEnd() + `\n\n${stageHeader}\n${bullet}\n`;
    }

    saveWorkflowDocument(slug, raw);
    item.status = 'applied';
    item.applied_at = new Date().toISOString();
    doc.pending_count = (doc.items || []).filter(p => p.status === 'pending').length;
    atomicWriteJSON(optPath, doc);

    let memory = null;
    try { memory = await consolidateChannelMemory(slug); } catch {}
    try { studioBus.emit('autopilot.changed', {channel: slug, reason: 'optimization_applied', opt_id: optId}); } catch {}
    return {ok: true, channel: slug, item, memory};
  }

  async function buildPortfolioSnapshot() {
    const resolvedAll = chMgr.resolveAllChannels({includeArchived: true});
    const resolvedBySlug = new Map(resolvedAll.active.filter(c => c.slug).map(c => [c.slug, c]));
    const slugs = listActiveSlugs();
    const configs = loadAllConfigs();
    const growthByCh = new Map(listGrowthPlans().map(p => [p.channel, p]));
    const radarAll = radar ? radar.getLatest('all') : {channels: {}};
    const boardDoc = board.read();
    let fleetSnap = {nodes: [], channel_owners: [], approvals: []};
    if (fleetHub) {
      try { fleetSnap = await fleetHub.overview({refreshSelf: false}); } catch {}
    }
    const ownerByCh = new Map((fleetSnap.channel_owners || []).map(o => [o.channel_slug, o]));
    const allChecklists = checklists.list();

    const channels = slugs.map(slug => {
      const cp = readJSON(path.join(baseProduction, 'channels', slug, 'checkpoint.json'), {}) || {};
      const wf = loadChannelWorkflow(slug, baseProduction);
      const cfg = configs[slug] || defaultChannelConfig(slug, wf);
      const resCh = resolvedBySlug.get(slug);
      const owner = ownerByCh.get(slug);
      const growth = growthByCh.get(slug) || null;
      const optDoc = readJSON(path.join(optDir, `${slug}.json`), {items: []}) || {items: []};
      const pendingOpts = (optDoc.items || []).filter(i => i.status === 'pending').length;
      const radarCh = radarAll.channels?.[slug] || null;
      const topKey = (radarCh?.keys || []).find(k => !k.covered_already) || (radarCh?.keys || [])[0] || null;
      const pendingApprovals = (fleetSnap.approvals || []).filter(a => a.channel_slug === slug && a.status === 'pending');

      const boardId = resCh?.boardId || null;
      const openTasks = boardId ? (boardDoc.tasks || []).filter(t => t.channelId === boardId && t.stage !== 'done').length : 0;

      const ytId = resCh?.yt || null;
      const ytAuth = Boolean(resCh?.authorized);
      const publicVideos = resCh?.publicVideoCount ?? 0;
      const activeChecklists = allChecklists.filter(c => c.channel === slug && c.status !== 'completed');
      const readiness = resCh?.readiness || {code: 'in_progress', label: 'Đang sản xuất', tone: 'muted', postingReady: false, postingEpisode: null, postingCount: 0, reviewUrl: null};

      // Compute clear #1 next priority action for the operator
      let priority_action = cp.next || 'Chưa ghi bước tiếp theo.';
      let priority_kind = 'continue';
      if (readiness.postingReady && resCh?.scheduleSummary?.dueToday) {
        priority_action = `Hôm nay đến lịch (${resCh.scheduleSummary.nextSlotLabel}) · Gói ${readiness.postingEpisode || cp.episode} đã sẵn sàng đăng tay!`;
        priority_kind = 'ready';
      } else if (pendingApprovals.length > 0) {
        priority_action = `Duyệt ${pendingApprovals.length} cổng HITL đang chờ (${pendingApprovals[0].gate_kind}: ${pendingApprovals[0].episode})`;
        priority_kind = 'approval';
      } else if (pendingOpts > 0) {
        priority_action = `Xem & áp dụng ${pendingOpts} đề xuất tối ưu WORKFLOW.md cho kênh`;
        priority_kind = 'optimize';
      } else if (topKey && topKey.opportunity_score >= 70 && !topKey.launched) {
        priority_action = `Key nóng ${topKey.opportunity_score}/100: "${topKey.keyword}" — bấm Lập tập mới`;
        priority_kind = 'radar';
      }

      return {
        id: slug,
        slug,
        name: resCh?.title || cp.name || slug,
        local_name: resCh?.localName || cp.name || slug,
        youtube_id: ytId,
        youtube_title: resCh?.youtubeTitle || null,
        youtube_handle: resCh?.youtubeHandle || '',
        youtube_thumbnail: resCh?.youtubeThumbnail || '',
        youtube_synced_at: resCh?.youtubeSyncedAt || null,
        name_source: resCh?.nameSource || 'checkpoint',
        niche: resCh?.niche || '',
        color: resCh?.color || 'sea',
        template: resCh?.template || 'custom',
        board_id: boardId,
        fixed_youtube: Boolean(resCh?.fixed),
        episode: cp.episode || '—',
        title: cp.title || '',
        status: cp.status || '',
        next: cp.next || '',
        engine: wf.engine,
        engine_label: ENGINE_CHECKS[slug]?.label || wf.engine,
        market: wf.market,
        language: wf.language,
        mode: cfg.mode,
        daily_radar_enabled: cfg.daily_radar_enabled,
        owner_node: owner?.owner_node_id || resCh?.assignedNode || 'laptop-burst',
        assigned_node: resCh?.assignedNode || owner?.owner_node_id || 'laptop-burst',
        youtube_authorized: ytAuth,
        public_videos: publicVideos,
        subscriber_count: resCh?.subscriberCount ?? null,
        last_published_at: resCh?.lastPublishedAt || null,
        days_since_last_publish: resCh?.daysSinceLastPublish ?? null,
        median_views: growth?.median_views ?? null,
        best_archetype: growth?.packaging_bandit?.exploit_best || null,
        pending_approvals: pendingApprovals.length,
        pending_optimizations: pendingOpts,
        open_tasks: openTasks,
        active_checklists: activeChecklists.length,
        schedule: resCh?.schedule || null,
        schedule_summary: resCh?.scheduleSummary || null,
        manual_ready: readiness.code,
        manual_ready_label: readiness.label,
        manual_ready_tone: readiness.tone,
        posting_ready: Boolean(readiness.postingReady),
        posting_episode: readiness.postingEpisode || null,
        posting_count: readiness.postingCount || 0,
        review_url: readiness.reviewUrl || null,
        studio_url: resCh?.studioUrl || null,
        studio_upload_url: resCh?.studioUploadUrl || null,
        top_key: topKey ? {
          key_id: topKey.key_id,
          keyword: topKey.keyword,
          score: topKey.opportunity_score,
          velocity_tag: topKey.velocity_tag,
          launched: Boolean(topKey.launched),
        } : null,
        breakout_count: radarCh?.breakout_count || 0,
        priority_action,
        priority_kind,
      };
    });

    const archivedChannels = resolvedAll.archived.map(c => ({
      id: c.id,
      slug: c.slug,
      name: c.title,
      local_name: c.localName,
      youtube_id: c.yt,
      youtube_handle: c.youtubeHandle,
      episode: c.cp?.episode || '—',
      board_id: c.boardId,
      archived_at: c.archivedAt,
      archived_reason: c.archivedReason || '',
    }));

    const calendar7d = chMgr.buildCalendar7Days(resolvedAll.active);
    const lastCycle = readJSON(lastCycleFile, null);
    return {
      at: new Date().toISOString(),
      totals: {
        channels: channels.length,
        pending_approvals: channels.reduce((s, c) => s + c.pending_approvals, 0),
        pending_optimizations: channels.reduce((s, c) => s + c.pending_optimizations, 0),
        breakout_keys: channels.reduce((s, c) => s + c.breakout_count, 0),
        semi_auto_channels: channels.filter(c => c.mode === 'semi_auto' || c.mode === 'overnight_pilot').length,
        youtube_authorized: channels.filter(c => c.youtube_authorized).length,
        due_today: channels.filter(c => c.schedule_summary?.dueToday).length,
        due_tomorrow: channels.filter(c => c.schedule_summary?.dueTomorrow).length,
        ready_to_post: channels.filter(c => c.posting_ready).length,
        archived_channels: archivedChannels.length,
        unbound_youtube: resolvedAll.unboundYoutube.length,
      },
      radar_day: radarAll.day || null,
      radar_generated_at: radarAll.generated_at || null,
      last_cycle: lastCycle,
      calendar_7d: calendar7d,
      unbound_youtube: resolvedAll.unboundYoutube,
      archived_channels: archivedChannels,
      templates: CHANNEL_TEMPLATES,
      channels,
    };
  }

  async function runAutopilotCycle({channels = null, offline = false, executeApproved = false} = {}) {
    const configs = loadAllConfigs();
    const targetSlugs = (Array.isArray(channels) && channels.length ? channels : Object.keys(configs)).filter(s => configs[s]);
    const startedAt = new Date().toISOString();
    const actions = [];

    // 1. Daily Key Radar scan (includes _new-niches when running full fleet)
    let radarSummary = null;
    if (radar) {
      const scanAll = !channels || channels.length === 0;
      radarSummary = await radar.scan({channel: scanAll ? 'all' : targetSlugs[0], offline});
      actions.push({step: 'daily_radar', ok: true, day: radarSummary.day, scanned: radarSummary.channels_scanned?.length || 0});
    }

    const perChannel = {};
    for (const slug of targetSlugs) {
      const cfg = configs[slug];
      const chResult = {channel: slug, mode: cfg.mode, growth: null, memory: null, optimizations: 0, proposal_launched: null, overnight_step: null};

      if (cfg.auto_compile_growth) {
        try {
          const g = await compileChannelGrowth(slug);
          chResult.growth = {videos: g.public_videos_analyzed, median: g.median_views, best: g.packaging_bandit?.exploit_best};
        } catch (err) {
          chResult.growth = {error: err.message};
        }
      }

      if (cfg.auto_consolidate_memory) {
        try {
          const m = await consolidateChannelMemory(slug);
          chResult.memory = {lines: m.lines, kept: m.decisions_kept};
        } catch (err) {
          chResult.memory = {error: err.message};
        }
      }

      const opts = await synthesizeOptimizations(slug);
      chResult.optimizations = opts.pending_count;

      // Semi-Auto / Overnight Pilot: auto-draft at most max_daily_proposals Gate 1 proposal for top breakout key!
      if ((cfg.mode === 'semi_auto' || cfg.mode === 'overnight_pilot') && cfg.daily_radar_enabled && cfg.max_daily_proposals > 0 && radar) {
        const latestCh = radar.getLatest(slug);
        const todayStr = latestCh.day || new Date().toISOString().slice(0, 10);
        const alreadyToday = (latestCh.launched || []).filter(x => String(x.launched_at || '').startsWith(todayStr)).length;
        if (alreadyToday < cfg.max_daily_proposals) {
          const bestKey = (latestCh.data?.keys || []).find(k => !k.covered_already && !k.launched && k.opportunity_score >= cfg.min_breakout_score);
          if (bestKey) {
            const launched = await radar.launchEpisodeFromKey({
              channel: slug,
              keyword: bestKey.keyword,
              suggested_title: bestKey.suggested_title,
              hook_angle: bestKey.hook_angle,
              thumbnail_concept: bestKey.thumbnail_concept,
              recommended_archetype: bestKey.recommended_archetype,
              opportunity_score: bestKey.opportunity_score,
              key_id: bestKey.key_id,
              createGate1Approval: true,
              requestedBy: `autopilot:${cfg.mode}`,
            });
            chResult.proposal_launched = {episode: launched.episode, keyword: bestKey.keyword, score: bestKey.opportunity_score, approval_id: launched.approval_id};
          }
        }
      }

      // Overnight Pilot: advance 1 step ONLY for checklists whose Gate 1 is already approved!
      if (cfg.mode === 'overnight_pilot' && symphonyDaemon) {
        const chLists = checklists.list().filter(c => c.channel === slug && c.status !== 'completed');
        for (const cl of chLists) {
          const gate1 = (cl.items || []).find(i => i.id === 'gate1_brief_approval');
          if (gate1 && gate1.status === 'passed') {
            try {
              const stepped = await symphonyDaemon.stepEpisode({
                channel: slug,
                episode: cl.episode,
                dryRun: !executeApproved,
              });
              chResult.overnight_step = {episode: cl.episode, status: stepped.status, item_id: stepped.item_id || stepped.item?.id || null};
              break;
            } catch {}
          }
        }
      }

      perChannel[slug] = chResult;
    }

    const report = {
      ok: true,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      offline,
      channels_processed: targetSlugs.length,
      actions,
      per_channel: perChannel,
    };
    atomicWriteJSON(lastCycleFile, report);
    try { studioBus.emit('autopilot.cycle', {finished_at: report.finished_at, channels: targetSlugs.length}); } catch {}
    return report;
  }

  return {
    loadAllConfigs,
    saveChannelConfig,
    getWorkflowDocument,
    saveWorkflowDocument,
    synthesizeOptimizations,
    applyOptimization,
    buildPortfolioSnapshot,
    runAutopilotCycle,
  };
}
