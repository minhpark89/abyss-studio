/* Platform-Native Metadata Adapter for Abyss Omni-Post Hub (v1.6.0).
 * Adapts 1 master content bundle { title, description, tags, format } into 4 platform-native payloads:
 * - YouTube (Long / Shorts): Title (<=100c), Description (<=5000c), Tags (<=480c)
 * - Facebook Reels: Curiosity hook + binary comment CTA + Pinned First Comment
 * - Instagram Reels: DM/share trigger + 3-5 niche hashtags + 3:4 grid cover reminder
 * - TikTok: Search SEO in first 150 chars + HARD 5-hashtag cap + 2200-char limit */

function cleanText(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function truncateText(text, maxLen) {
  const str = cleanText(text);
  if (str.length <= maxLen) return str;
  const slice = str.slice(0, Math.max(0, maxLen - 1)).trimEnd();
  return `${slice}…`;
}

export function parseTagsList(rawTags) {
  const items = Array.isArray(rawTags)
    ? rawTags.map(v => String(v ?? ''))
    : String(rawTags ?? '').split(/[,;\n]+/);
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const clean = item.replace(/^#+/, '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function extractHashtags(text, rawTags = '', {maxCount = 5, excludeGeneric = false} = {}) {
  const candidates = [];
  const seen = new Set();
  const genericBlacklist = new Set(['fyp', 'foryou', 'foryoupage', 'viral', 'trending', 'reels', 'explore']);

  const pushTag = raw => {
    const token = String(raw || '')
      .replace(/^#+/, '')
      .replace(/[^\p{L}\p{N}_]+/gu, '')
      .trim();
    if (!token || token.length < 2 || token.length > 32) return;
    const lower = token.toLowerCase();
    if (excludeGeneric && genericBlacklist.has(lower)) return;
    if (seen.has(lower)) return;
    seen.add(lower);
    candidates.push(`#${token}`);
  };

  // Explicit tags first (highest intent)
  for (const t of parseTagsList(rawTags)) pushTag(t);
  // Inline hashtags from title/description next
  const inlineMatches = String(text || '').match(/#[\p{L}\p{N}_]{2,32}/gu) || [];
  for (const m of inlineMatches) pushTag(m);

  return candidates.slice(0, Math.max(0, maxCount));
}

function stripInlineHashtags(text) {
  return cleanText(text)
    .replace(/(?:^|\s)#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function firstMeaningfulLine(text) {
  const lines = stripInlineHashtags(text)
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  return lines[0] || '';
}

function normalizeYoutubeTagsString(rawTags) {
  const items = parseTagsList(rawTags);
  const out = [];
  let total = 0;
  for (const item of items) {
    if (total + item.length + 2 > 480) break;
    out.push(item);
    total += item.length + 2;
  }
  return out.join(', ');
}

function looksVietnamese(text) {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(String(text || ''));
}

export function adaptMetadataForPlatforms(master = {}) {
  const rawTitle = cleanText(master.title);
  const rawDescription = cleanText(master.description);
  const rawTags = master.tags ?? '';
  const format = String(master.format || 'short').toLowerCase() === 'long' ? 'long' : 'short';
  const isVi = looksVietnamese(`${rawTitle} ${rawDescription}`);

  const cleanHook = stripInlineHashtags(rawTitle) || firstMeaningfulLine(rawDescription) || 'Video mới';
  const bodyCore = stripInlineHashtags(rawDescription);
  const firstBodySentence = firstMeaningfulLine(bodyCore);

  // 1) YouTube (Long / Shorts)
  const ytTitle = truncateText(rawTitle || cleanHook, 100);
  const ytDesc = truncateText(rawDescription || cleanHook, 5000);
  const ytTags = normalizeYoutubeTagsString(rawTags);
  const ytWarnings = [];
  if (format === 'short' && ytTitle.length > 55) {
    ytWarnings.push('Tiêu đề Short > 55 ký tự dễ bị cắt trên feed di động.');
  }
  if (format === 'short') {
    ytWarnings.push('Nên gắn Related Video trỏ về tập dài 8–13 phút trong YouTube Studio.');
  }

  // 2) Facebook Reels (curiosity hook + binary comment CTA + Pinned First Comment)
  const fbHashtags = extractHashtags(`${rawTitle}\n${rawDescription}`, rawTags, {maxCount: 3, excludeGeneric: true});
  const fbCta = isVi
    ? 'Bạn chọn phương án A hay B? Bình luận ngay bên dưới!'
    : 'Which side would you pick — A or B? Drop your call below.';
  const fbPinnedComment = isVi
    ? `Theo bạn chi tiết nào bất ngờ nhất trong video này? Xem thêm phần đầy đủ tại trang nhé!`
    : `Which moment surprised you most? Let us know below!`;
  const fbParts = [cleanHook];
  if (firstBodySentence && firstBodySentence.toLowerCase() !== cleanHook.toLowerCase()) {
    fbParts.push(truncateText(firstBodySentence, 260));
  }
  fbParts.push(fbCta);
  if (fbHashtags.length) fbParts.push(fbHashtags.join(' '));
  const fbCaption = truncateText(fbParts.join('\n\n'), 2200);
  const fbWarnings = [];
  if (format === 'long') {
    fbWarnings.push('Facebook Reels API chỉ nhận video dọc 9:16 từ 3–90s (dùng nút Cắt 9:16 nếu đây là tập dài).');
  }

  // 3) Instagram Reels (DM/share trigger + 3-5 niche hashtags + 3:4 grid safe cover reminder)
  const igHashtags = extractHashtags(`${rawTitle}\n${rawDescription}`, rawTags, {maxCount: 5, excludeGeneric: true});
  const igShareTrigger = isVi
    ? 'Gửi ngay cho người bạn cần xem điều này!'
    : 'Send this to the friend who would never guess the ending.';
  const igParts = [cleanHook];
  if (firstBodySentence && firstBodySentence.toLowerCase() !== cleanHook.toLowerCase()) {
    igParts.push(truncateText(firstBodySentence, 280));
  }
  igParts.push(igShareTrigger);
  if (igHashtags.length) igParts.push(igHashtags.join(' '));
  const igCaption = truncateText(igParts.join('\n\n'), 2200);
  const igWarnings = [];
  if (igHashtags.length < 3) {
    igWarnings.push('Gợi ý thêm 3–5 hashtag đúng ngách để Instagram phân loại tệp người xem chuẩn hơn.');
  }

  // 4) TikTok (Search SEO in first 150 chars + HARD 5-hashtag cap + 2200-char limit)
  const ttHashtags = extractHashtags(`${rawTitle}\n${rawDescription}`, rawTags, {maxCount: 5, excludeGeneric: false}).slice(0, 5);
  const keywordTail = parseTagsList(rawTags).slice(0, 3).join(' · ');
  let seoLead = cleanHook;
  if (firstBodySentence && firstBodySentence.toLowerCase() !== cleanHook.toLowerCase() && seoLead.length < 110) {
    seoLead = `${seoLead} — ${firstBodySentence}`;
  } else if (keywordTail && seoLead.length < 115) {
    seoLead = `${seoLead} (${keywordTail})`;
  }
  seoLead = truncateText(seoLead, 150);

  const ttExtraBody = bodyCore && bodyCore.length > firstBodySentence.length + 20
    ? truncateText(bodyCore, 500)
    : '';
  const ttHashLine = ttHashtags.join(' ');
  const ttMaxBodyLen = Math.max(200, 2200 - (ttHashLine ? ttHashLine.length + 2 : 0));
  const ttTextBlock = truncateText(
    ttExtraBody && !ttExtraBody.toLowerCase().startsWith(seoLead.slice(0, 24).toLowerCase())
      ? `${seoLead}\n\n${ttExtraBody}`
      : seoLead,
    ttMaxBodyLen,
  );
  const ttCaption = ttHashLine ? `${ttTextBlock}\n\n${ttHashLine}` : ttTextBlock;
  const ttWarnings = [];
  if (parseTagsList(rawTags).length > 5) {
    ttWarnings.push('Đã tự rút gọn về tối đa 5 hashtag theo giới hạn chuẩn TikTok 2026.');
  }

  return {
    youtube: {
      title: ytTitle,
      description: ytDesc,
      tags: ytTags,
      charCount: ytDesc.length,
      maxChars: 5000,
      titleCount: ytTitle.length,
      maxTitleChars: 100,
      warnings: ytWarnings,
    },
    facebook_reels: {
      caption: fbCaption,
      pinnedComment: fbPinnedComment,
      charCount: fbCaption.length,
      maxChars: 2200,
      hashtags: fbHashtags,
      hashtagCount: fbHashtags.length,
      warnings: fbWarnings,
    },
    facebook_profile_reels: {
      caption: fbCaption,
      pinnedComment: fbPinnedComment,
      charCount: fbCaption.length,
      maxChars: 2200,
      hashtags: fbHashtags,
      hashtagCount: fbHashtags.length,
      warnings: [
        ...fbWarnings,
        'Facebook Cá nhân đăng qua Chrome riêng (AI Chrome dừng trước nút Đăng hoặc Đăng tay).',
      ],
    },
    instagram_reels: {
      caption: igCaption,
      charCount: igCaption.length,
      maxChars: 2200,
      hashtags: igHashtags,
      hashtagCount: igHashtags.length,
      maxHashtags: 5,
      gridNote: 'Ảnh lưới Instagram hiển thị 3:4 (1080×1440): giữ chữ/chủ thể bìa trong vùng giữa y:340–1200.',
      warnings: igWarnings,
    },
    tiktok: {
      caption: ttCaption,
      seoLead,
      charCount: ttCaption.length,
      maxChars: 2200,
      hashtags: ttHashtags,
      hashtagCount: ttHashtags.length,
      maxHashtags: 5,
      warnings: ttWarnings,
    },
  };
}
