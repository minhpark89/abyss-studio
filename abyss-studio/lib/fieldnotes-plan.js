import path from 'node:path';
import fs from 'node:fs';
import {root, data, production, outputs} from './config.js';
import {readProductionJSON as read} from './production-index.js';

function releaseAction(current, observation, report) {
  if (!current?.id || !observation.at) return [];
  const {episode, id} = current;
  const observed = current.at || observation.at;
  const vnTime = value => new Date(value).toLocaleString('vi-VN', {timeZone:'Asia/Ho_Chi_Minh'});
  if (current.status === 'scheduled' && current.scheduledAt) {
    return [{episode, status:'Đã hẹn giờ', action:'Giữ gói đã hẹn. Chuẩn bị Short dẫn tới tập dài sau khi quan sát thấy tập công khai.',
      measure:`Lịch YouTube ${vnTime(current.scheduledAt)} (VN). Kiểm lúc ${vnTime(observed)}.`}];
  }
  if (current.status !== 'public' || !current.publishedAt) return [];
  const ageHours = (Date.parse(observed) - Date.parse(current.publishedAt)) / 3600000;
  const milestone = [168, 48, 24].find(hours => ageHours >= hours);
  if (!milestone) return [{episode, status:'Trong 24 giờ đầu', action:'Giữ tựa và bìa mở màn. Dùng đúng tập dài làm đích cho Short.',
    measure:`Mốc 24 giờ vào ${vnTime(Date.parse(current.publishedAt) + 86400000)} (VN).`}];
  const point = observation.tracking?.[id]?.milestones?.[milestone];
  const ref = report?.suggestedSources?.videos?.[id];
  const top = ref?.refresh_error ? null : ref?.referrers?.[0];
  const signal = top && report.suggestedSources.source_videos?.[top.id]?.title;
  return [{episode, status:`Đối chiếu mốc ${milestone / 24} ngày`,
    action:signal ? `So câu hỏi trong “${signal}” với 30 giây mở tập này trước khi chốt câu mở tập kế.`
      : 'Giữ phương án hiện tại cho đến khi có nguồn giới thiệu và đường giữ chân để chọn một thay đổi.',
    measure:[point?.state === 'captured' ? `${point.views} lượt xem ở lần đo ${vnTime(point.checked)} (VN).` : 'Chưa có số lượt xem đã đo tại mốc.',
      signal ? `Nguồn trên đưa tới ${top.views} lượt, ${top.minutes} phút trong kỳ báo cáo từ ${ref.start_pacific} đến ${ref.end_requested_pacific} (ngày Thái Bình Dương).` : ''].filter(Boolean).join(' ')}];
}

export function fieldnotesPlan(rows, checkpoint, observation, report) {
  const settings=read(path.join(production,'channels/abyss-fieldnotes/operations.json'));
  if (!settings) return null;
  const evidence=read(path.join(root,'research/fieldnotes-growth-20261126/channel-status.json'), {});
  const analytics=report?.analytics;
  const activity=new Map((analytics?.videos || []).map(v=>[v.video,v]));
  const sources=report?.suggestedSources;
  const videos=rows.filter(v=>v.status==='public').sort((a,b)=>(b.publishedAt||'').localeCompare(a.publishedAt||'')).map(v=>{
    const totals=activity.get(v.id);
    const s=sources?.videos?.[v.id];
    return {episode:v.episode || '',title:v.title,id:v.id,published:v.publishedAt,views:v.views,observed:v.at,
      periodViews:totals?.views,seconds:totals?.averageViewDuration,percentage:totals?.averageViewPercentage,
      suggested:s?.suggested?.views,minutes:s?.suggested?.estimatedMinutesWatched,
      detailViews:s?.referrers?.length?s.reported_detail_views:null,sourceStart:s?.start_pacific,sourceEnd:s?.end_requested_pacific,
      sources:(s?.referrers||[]).map(r=>({...r,...sources.source_videos?.[r.id]})),
      milestones:observation.tracking?.[v.id]?.milestones||{}};
  });
  const book=fs.statSync(path.join(outputs,'fieldnotes-operations/Abyss-Fieldnotes.xlsx'),{throwIfNoEntry:false});
  return {videos,periodStart:analytics?.start,periodEnd:analytics?.end,reportAt:report?.at,observed:observation.at,exportedAt:book?.mtime.toISOString(),
    actions:[...releaseAction(rows.find(v=>v.episode===checkpoint?.episode), observation, report), ...settings.actions],
    thumbnailReview:settings.thumbnailReview,queue:checkpoint?.queue||[],sheetId:settings.googleSheetId,
    sheetSync:read(path.join(data,'fieldnotes-sheets/sync.json'),{}),
    baseline:{video:settings.baselineVideo,recorded:evidence.at,...evidence.studio_owner_snapshot}};
}
