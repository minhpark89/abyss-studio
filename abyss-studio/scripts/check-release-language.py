"""Check Fieldnotes streams, captions, published metadata and available overlay cues.
Review frames from the encoded movie for titles baked into footage or drawn in code.
Usage: python scripts/check-release-language.py <delivery-directory> [--ffprobe path]
"""
import argparse,json,re,subprocess,shutil,os,sys
from fractions import Fraction
from pathlib import Path
root=Path(__file__).resolve().parents[1]
if str(root/"scripts") not in sys.path:
    sys.path.insert(0,str(root/"scripts"))
import fieldnotes_editorial as editorial
from fieldnotes_visual import release_visual,caption_mode
from fieldnotes_sound import verify_master_mix

# Apply these patterns to display text only. Shot IDs, file names, receipt
# IDs, archival citations and private review pages are legitimate metadata.
tracking_label = re.compile(
    r"\babyss\s+fieldnotes\s*(?:[/|·:#–—-]\s*)+(?:ep(?:isode)?[. ]*)?d?\s*\d+\b"
    r"|\bnoaa\s*[/|·:#–—-]\s*dive\s*#?\s*\d+\b"
    r"|(?:^|[/|·:–—])\s*dive\s*#?\s*0*\d+\s*$"
    r"|(?:^|[/|·:–—])\s*d\d{3,4}\s*(?:$|[/|·:–—])"
    r"|\bmuse\s*(?:[/|·:–—-]\s*)?reconstruction\b",
    re.IGNORECASE,
)

def check_display_text(value, source):
    plain = re.sub(r"\{[^{}]*\}", "", value)
    plain = re.sub(r"\\[Nnh]", " ", plain).strip()
    if tracking_label.search(plain):
        raise ValueError(f"Internal tracking label in {source}: {plain!r}")

def check_overlay_cues(delivery):
    build = delivery.resolve().parent
    score = build / "qa" / "full-score.json"
    if not score.is_file():
        score = build / "web" / "score.json"
    cuts = []
    if score.is_file():
        cuts = json.loads(score.read_text("utf-8-sig")).get("cuts", [])
    titles = 0
    for cut in cuts:
        if isinstance(cut.get("title"), str) and cut["title"]:
            check_display_text(cut["title"], f"{score.name} / {cut.get('mode', '')}")
            titles += 1
    modes = {cut.get("mode") for cut in cuts}
    tracks = 0
    for path in sorted([*(build / "edit").glob("*.ass"),*(delivery/"typography").glob("*.ass")]):
        if modes and path.stem not in modes:
            continue
        tracks += 1
        # Events have a declared column layout; the final Text field may contain commas.
        columns = []
        events = False
        for line in path.read_text("utf-8-sig").splitlines():
            if line.startswith("["):
                events = line.strip().casefold() == "[events]"
                continue
            if not events:
                continue
            if line.startswith("Format:"):
                columns = [c.strip().lower() for c in line.partition(":")[2].split(",")]
            if line.startswith("Dialogue:") and columns and columns[-1] == "text":
                fields = line.partition(":")[2].split(",", len(columns)-1)
                if len(fields) == len(columns):
                    check_display_text(fields[-1], path.name)
    return {"timeline_titles": titles, "ass_tracks": tracks,
            "encoded_frame_review": "Inspect both upper corners at shot changes, including code-rendered opening titles."}

def growth_review(directory, movie, info):
    sidecar=movie.with_suffix(".short.json")
    if sidecar.is_file() or re.search(r"(?:^|[-_])short(?:s|[-_.]|$)",movie.stem,re.I):
        picture=next(s for s in info['streams'] if s['codec_type']=='video')
        caption_mode(picture['width'],picture['height'],True)
        record=editorial.load(sidecar)
        receipt_path=directory/record["mix_receipt"]
        receipt=editorial.check_mix_receipt(receipt_path)
        caption=directory/record["captions"]
        public=directory/record["description"]
        for file,field in ((movie,"sha256"),(caption,"captions_sha256"),(public,"description_sha256")):
            if editorial.digest(file)!=record[field]:
                raise ValueError(f"Short delivery changed after encode: {file.name}")
        timing=editorial.load(receipt_path.parent/receipt["timing"]["file"])
        from fieldnotes_short_visual import ARCHIVE, preflight
        picture_gate=record.get("picture_gate")
        if record["sha256"] not in ARCHIVE:
            from fieldnotes_portrait import anchor
            if not picture_gate or picture_gate.get("version")!=2:
                raise ValueError("Short is missing the Fieldnotes motion and evidence gate")
            edit=picture_gate["edit"]
            segments={s["id"]:s for s in timing["segments"]}
            starts=[anchor(s,segments,timing["fps"]) for s in edit["shots"]]+[timing["frames"]]
            actual=preflight(edit,(directory/picture_gate["base"]).resolve(),starts,timing)
            if actual["shots"]!=picture_gate["shots"]:
                raise ValueError("Short sources, framing or motion changed after encoding")
        cues=editorial.check_caption_track(caption,timing)
        editorial.check_public(public.read_text("utf-8-sig"))
        audio=verify_master_mix(movie,receipt_path.parent/receipt["mix"]["file"])
        type_check={}
        if "typography" in record:
            from fieldnotes_short_type import audit_ass
            for key in ("ass","title",*(["thumbnail"] if "thumbnail" in record else [])):
                if editorial.digest(directory/record[key])!=record[key+"_sha256"]:
                    raise ValueError(f"Short {key} changed after encoding")
            title=(directory/record["title"]).read_text("utf-8-sig").strip()
            if not 1<=len(title)<=100 or len(title.splitlines())!=1:
                raise ValueError("Short title must fit on one line in 100 characters")
            type_check=audit_ass(directory/record["ass"],cues,timing,record["typography"]["accent"])
        return {"format":"short","caption_cues":len(cues),"bed_below_speech_lu":receipt["bed_below_speech_lu"],
                "encoded_mix_check":audio,**({"picture_gate":picture_gate["version"]} if picture_gate else {}),
                **({"word_sync":type_check} if type_check else {})}
    episode_root = root / "production/episodes"
    if not movie.resolve().is_relative_to(episode_root):
        return None
    parts = movie.resolve().relative_to(episode_root).parts
    if not re.fullmatch(r"D\d{3,}", parts[0]):
        return None
    if int(parts[0][1:]) < 12 or re.search(r"opening|preview|preflight|sample|short|proof", movie.stem, re.I):
        return None
    if movie.stem != parts[0] and not any(re.search(r"full|final", p, re.I) for p in parts[1:]):
        return None
    review = editorial.load(directory.parent / "growth-review.json")
    if review["episode"] != parts[0]:
        raise ValueError("Growth review belongs to another episode")
    editorial.packaging(review)
    picture = next(s for s in info["streams"] if s["codec_type"] == "video")
    duration = float(picture["duration"])
    frame_s = 1 / float(Fraction(picture["avg_frame_rate"]))
    editorial.check_beats(review, duration, frame_s)
    receipt_path=directory.parent/review["mix_receipt"]
    receipt=editorial.check_mix_receipt(receipt_path)
    timing=editorial.load(receipt_path.parent/receipt["timing"]["file"])
    if abs(duration-timing["duration"])>max(.05,frame_s):
        raise ValueError("Master and measured narration timelines differ")
    captions = sorted(directory.rglob("*.srt"))
    if not captions:
        raise ValueError("Provide an English SRT to verify the released narration")
    for track in captions:
        editorial.check_caption_track(track,timing)
    public = editorial.description({**review["description"], "duration_s": duration})
    desc_path=directory/(parts[0]+"-description-en.txt") if review.get('visual_profile')=='abyss-fieldnotes/hybrid-2d-explainer' else directory/"description-en.txt"
    if public != desc_path.read_text("utf-8-sig").strip():
        raise ValueError("Public description differs from the reviewed hook, chapters, context and credits")
    if (directory / "title-en.txt").read_text("utf-8-sig").strip() not in [v["title"] for v in review["options"]]:
        raise ValueError("Release title is missing from the three reviewed options")
    audio=verify_master_mix(movie,receipt_path.parent/receipt["mix"]["file"])
    return {"episode":parts[0], "options":len(review["options"]), "beats":len(review["beats"]),
            "bed_below_speech_lu":receipt["bed_below_speech_lu"],"encoded_mix_check":audio}


def check(directory,probe):
 policy=json.loads((root/'production/channel-setup.json').read_text('utf8'))['production']['release_language_policy']
 assert policy['audience_market']=='US' and policy['caption_languages']==['en-US']
 tracks={};sidecars=[];growth={};mp4s=list(directory.glob('*.mp4'))
 if not mp4s:raise ValueError('No MP4 in delivery')
 vi=re.compile(r'[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]',re.I)
 for p in directory.rglob('*'):
  if not p.is_file():continue
  if re.search(r'(?:^|[._-])(?:vi|vie|vi-vn)(?:[._-]|$)',p.name,re.I):raise ValueError(f'Unexpected language in filename: {p.name}')
  if p.suffix.lower() in ['.srt','.vtt','.ass','.ssa','.ttml','.sbv','.dfxp','.lrc']:
   if not re.search(r'(?:^|[-_.])(?:en(?:-US)?|eng)\.',p.name,re.I):raise ValueError(f'Caption language not declared as English: {p.name}')
   if vi.search(p.read_text('utf-8-sig')):raise ValueError(f'Unexpected text in captions: {p.name}')
   sidecars.append(p.name)
  if p.suffix.lower()=='.mp4':
   info=json.loads(subprocess.check_output([str(probe),'-v','error','-show_streams','-of','json',str(p)]));streams=[(s['codec_type'],s.get('tags',{}).get('language','und')) for s in info['streams'] if s['codec_type'] in ['audio','subtitle']]
   if not any(t=='audio' for t,_ in streams) or any(l not in ('eng','en','en-US') for _,l in streams):raise ValueError(f'Audio/caption stream mismatch: {p.name}: {streams}')
   tracks[p.name]=streams
   if p.resolve().is_relative_to((root/'production/episodes').resolve()):
    release_visual(directory,p,next(s for s in info['streams'] if s['codec_type']=='video'))
   trial=growth_review(directory,p,info)
   if trial:growth[p.name]=trial
  if p.name in ['YOUTUBE_UPLOAD.md','description-en.txt','metadata.json','review.html'] and (re.search(r'Vietnamese|D\d{3}-vi\.|srclang\s*=\s*["\']vi',p.read_text('utf8'),re.I) or vi.search(p.read_text('utf8'))):raise ValueError(f'Unexpected publication language in {p.name}')
 result=dict(market=policy['audience_market'],language='en-US',streams=tracks,sidecars=sorted(sidecars),
             viewer_titles=check_overlay_cues(directory))
 if growth:result["growth_review"]=growth
 return result
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('directory',type=Path);parser.add_argument('--ffprobe',type=Path);args=parser.parse_args()
 probe=args.ffprobe or os.environ.get('FFPROBE_PATH') or shutil.which('ffprobe') or Path(os.environ.get('VIRAL_RESEARCH_ROOT','E:/DROPSHIP/SHARE LAPTOP/VIRAL RESEARCH'))/'repo/bin/ffprobe.exe'
 print(json.dumps(check(args.directory,probe),indent=2))
