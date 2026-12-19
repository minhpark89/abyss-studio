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

EPISODE_CODE_RE = re.compile(r"^(?:D\d{3,}|S\d{2}E\d{2}|WC\d{3,}|DA\d{2,})$")
TARGET_MASTER_LUFS = -14.0
BUNDLED_FFPROBE = root / "tools/ffmpeg-nvenc" / ("ffprobe.exe" if os.name == "nt" else "ffprobe")

# Apply these patterns to display text only. Shot IDs, file names, receipt
# IDs, archival citations and private review pages are legitimate metadata.
tracking_label = re.compile(
    r"\babyss\s+fieldnotes\s*(?:[/|·:#–—-]\s*)+(?:ep(?:isode)?[. ]*)?(?:d?\s*\d+|s\d{2}e\d{2})\b"
    r"|\bweather\s+casebook\s*(?:[/|·:#–—-]\s*)+(?:ep(?:isode)?[. ]*)?wc\s*\d+\b"
    r"|\bdrama\s*(?:&|and)\s*action\s+lab\s*(?:[/|·:#–—-]\s*)+(?:ep(?:isode)?[. ]*)?da\s*\d+\b"
    r"|\bnoaa\s*[/|·:#–—-]\s*dive\s*#?\s*\d+\b"
    r"|(?:^|[/|·:–—])\s*dive\s*#?\s*0*\d+\s*$"
    r"|(?:^|[/|·:–—])\s*(?:d\d{3,4}|s\d{2}e\d{2}|wc\d{3,4}|da\d{2,4})\s*(?:$|[/|·:–—])"
    r"|\b(?:wc\d{3,4}|da\d{2,4})\b"
    r"|\bmuse\s*(?:[/|·:–—-]\s*)?reconstruction\b"
    r"|\bai(?:\s+|\s*[/|·:–—-]\s*)reconstruction\b",
    re.IGNORECASE,
)


def _infer_engine(directory: Path, episode_code: str, gate0: dict | None = None) -> str:
    if isinstance(gate0, dict):
        eng = gate0.get("engine") or (gate0.get("meta") or {}).get("engine")
        if isinstance(eng, str) and eng.strip():
            return eng.strip()
    for cand in (
        directory / "manifest.json",
        directory.parent / "manifest.json",
        directory.parent / "timeline.json",
        directory / "timeline.json",
        directory.parent / "episode.json",
    ):
        if not cand.is_file():
            continue
        try:
            doc = json.loads(cand.read_text("utf-8-sig"))
        except Exception:
            continue
        if isinstance(doc, dict):
            eng = (
                doc.get("engine")
                or (doc.get("meta") or {}).get("engine")
                or doc.get("visual_profile")
                or doc.get("profile")
            )
            if isinstance(eng, str) and eng.strip():
                return eng.strip()
    if episode_code.startswith("WC"):
        return "weather-25d-canvas"
    if episode_code.startswith("DA"):
        return "drama-25d-canvas"
    return "fieldnotes-25d-canvas"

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

def check_fieldnotes_companion(directory, movie, picture, episode):
    """Verify the native sidecar, audio and motion receipts from run_episode --stage short."""
    build = directory.parent
    timeline = editorial.load(directory / "timeline.json")
    meta = episode["meta"]
    companion = next((s for s in episode["companion_shorts"]
                      if movie.stem == meta["slug"] + "-" + s["id"]), None)
    if (not companion or timeline.get("format") != "short" or timeline.get("language") != "en-US"
            or timeline["episode_id"] != meta["episode_id"] or timeline["video"] != movie.name
            or timeline["title"] != companion["title"]):
        raise ValueError("Companion does not match the episode manifest")
    duration = float(picture["duration"])
    frames = int(picture["nb_frames"])
    if ((picture["width"], picture["height"]) != (1080, 1920)
            or Fraction(picture["avg_frame_rate"]) != 24 or frames != timeline["frames"]
            or not 28 <= duration <= 35 or abs(duration - companion["target_duration_s"]) > .05):
        raise ValueError("Unexpected companion dimensions, cadence or duration")
    qa = build / "qa"
    verdict = editorial.load(qa / "verify-report.json")
    playback = editorial.load(qa / "playback.json")
    render = editorial.load(qa / "render-stats.json")
    sha = editorial.digest(movie)
    if (not verdict["passed"] or verdict["sha256"] != sha or render["output_sha256"] != sha
            or {g["gate"] for g in verdict["gates"] if g["passed"]} != set(range(1, 11))
            or not editorial.load(qa / "packaging-gate0.json")["passed"]
            or not playback["passed"] or playback["total_dropped_frames"]
            or playback["full_1x"]["total_frames"] != frames or render["intermediate_jpegs_written"]):
        raise ValueError("Incomplete or mismatched companion render and playback evidence")
    shots = timeline["shots"]
    beats = companion.get("beats") or []
    if not beats:
        by_id = {b["id"]: b for b in episode["beats"]}
        beats = [by_id[key] for key in companion["beat_ids"]]
    if (len(shots) < 3 or shots[0]["frame"] != 0 or shots[-1]["end"] != frames
            or not shots[-1]["visual_params"].get("related_video")
            or "related video" not in shots[-1]["text"].lower()):
        raise ValueError("Missing companion opening, explanation or Related Video invitation")
    cursor = 0
    for shot, beat in zip(shots, beats, strict=True):
        if (shot["beat_id"] != beat["id"] or shot["text"] != beat["text"]
                or shot["frame"] != cursor or shot["end"] <= cursor
                or shot["visual_type"] != beat["visual_type"] or shot["asset_ref"] != beat["asset_ref"]):
            raise ValueError("Companion edit differs from the episode")
        cursor = shot["end"]
        check_display_text(shot["chapter_label"], shot["beat_id"])
        check_display_text((shot.get("kinetic") or {}).get("text", ""), shot["beat_id"])
    script = " ".join(b["text"] for b in beats).split()
    if (directory / "script_vo.txt").read_text("utf-8-sig").split() != script:
        raise ValueError("Companion script changed after production")
    for field, header in (("captions_srt", 2), ("captions_vtt", 1)):
        track = (directory / timeline[field]).read_text("utf-8-sig").strip()
        blocks = re.split(r"\n\s*\n", track.removeprefix("WEBVTT").strip())
        words = " ".join(" ".join(b.splitlines()[header:]) for b in blocks)
        if words.split() != script or len(blocks) != playback["full_1x"]["cues_seen"]:
            raise ValueError("Caption track differs from the companion narration or playback")
    editorial.check_public(timeline["title"])
    voice = editorial.load(qa / "voice-qa.json")
    mix = editorial.load(qa / "audio-mix.json")
    if (not voice["passed"] or voice["expressiveness_score"] < 85
            or abs(mix["mix_lufs"] + 14) > .5 or mix["mix_tp_dbtp"] > -1.2):
        raise ValueError("Companion voice or mix outside the Fieldnotes targets")
    audio = verify_master_mix(movie, build / "work" / "voice" / "mix_master.wav")
    return {"format": "short", "engine": meta["engine"], "caption_cues": len(blocks),
            "shots": len(shots), "encoded_mix_check": audio, "sha256": sha}


def check_v25d_companion(directory, movie, picture, episode):
    """Verify Weather / Drama 2.5D Canvas Companion Short receipts (pre- and post-verify_master)."""
    build = directory.parent
    timeline = editorial.load(directory / "timeline.json")
    meta = episode["meta"]
    companion = next((s for s in episode.get("companion_shorts", [])
                      if movie.stem == meta["slug"] + "-" + s["id"]), None)
    if (not companion or timeline.get("format") != "short" or timeline.get("language") != "en-US"
            or timeline["episode_id"] != meta["episode_id"] or timeline["video"] != movie.name):
        raise ValueError("Companion short does not match episode manifest")
    duration = float(picture["duration"])
    frames = int(picture["nb_frames"])
    if ((picture["width"], picture["height"]) != (1080, 1920)
            or Fraction(picture["avg_frame_rate"]) != 24 or frames != timeline["frames"]
            or not 18 <= duration <= 60):
        raise ValueError("Unexpected companion dimensions, cadence or duration")
    qa = build / "qa"
    render = editorial.load(qa / "render-stats.json")
    sha = editorial.digest(movie)
    if render.get("output_sha256") != sha or render.get("intermediate_jpegs_written"):
        raise ValueError("Companion render SHA or zero-JPEG pipe mismatch")
    shots = timeline["shots"]
    beats = companion.get("beats") or []
    if not beats:
        by_id = {b["id"]: b for b in episode["beats"]}
        beats = [by_id[key] for key in companion.get("beat_ids", []) if key in by_id]
    if len(shots) < 3 or shots[0]["frame"] != 0 or shots[-1]["end"] != frames:
        raise ValueError("Companion shots do not cover full frame span")
    for shot in shots:
        check_display_text(shot.get("chapter_label") or "", shot["beat_id"])
        check_display_text((shot.get("kinetic") or {}).get("text", ""), shot["beat_id"])
    editorial.check_public(timeline.get("title") or companion.get("title") or "")
    for field in ("captions_srt", "captions_vtt"):
        track = (directory / timeline[field]).read_text("utf-8-sig").strip()
        if not track:
            raise ValueError(f"Empty companion caption track: {field}")
        editorial.check_public(track)
    voice = editorial.load(qa / "voice-qa.json")
    mix = editorial.load(qa / "audio-mix.json")
    if (not voice.get("passed") or int(voice.get("expressiveness_score") or 0) < 85
            or abs(float(mix.get("mix_lufs", 0)) + 14.0) > 0.6 or float(mix.get("mix_tp_dbtp", 0)) > -0.9):
        raise ValueError("Companion voice or mix outside targets")
    audio = verify_master_mix(movie, build / "work" / "voice" / "mix_master.wav")
    return {"format": "short", "engine": meta["engine"], "shots": len(shots),
            "encoded_mix_check": audio, "sha256": sha}


def growth_review(directory, movie, info):
    sidecar=movie.with_suffix(".short.json")
    if sidecar.is_file() or re.search(r"(?:^|[-_])short(?:s|[-_.]|$)",movie.stem,re.I):
        picture=next(s for s in info['streams'] if s['codec_type']=='video')
        # Canvas companions use en-US sidecars and frame-addressed engine receipts.
        manifest = directory.parent / "episode.json"
        if not sidecar.is_file() and manifest.is_file():
            episode = editorial.load(manifest)
            meta = episode.get("meta", {})
            if meta.get("channel") == "abyss-fieldnotes" and meta.get("engine") == "fieldnotes-25d-canvas":
                caption_mode(picture["width"], picture["height"], False)
                return check_fieldnotes_companion(directory, movie, picture, episode)
            if meta.get("engine") in ("weather-25d-canvas", "drama-25d-canvas"):
                caption_mode(picture["width"], picture["height"], False)
                return check_v25d_companion(directory, movie, picture, episode)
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
    if not EPISODE_CODE_RE.fullmatch(parts[0]):
        return None
    if (
        (re.fullmatch(r"D\d+", parts[0]) and int(parts[0][1:]) < 12)
        or (parts[0].startswith("WC") and int(parts[0][2:]) < 10)
        or re.search(r"opening|preview|preflight|sample|short|proof|anchor", movie.stem, re.I)
    ):
        return None
    if movie.stem != parts[0] and not any(re.search(r"full|final", p, re.I) for p in parts[1:]):
        return None
    review_path = directory.parent / "growth-review.json"
    gate0_path = next(
        (
            p
            for p in (
                directory.parent / "packaging-gate0.json",
                directory.parent / "qa" / "packaging-gate0.json",
            )
            if p.is_file()
        ),
        None,
    )
    if not review_path.is_file() and gate0_path is not None:
        gate0 = editorial.load(gate0_path)
        if not gate0.get("passed"):
            raise ValueError("Packaging Gate 0 (packaging-gate0.json) did not pass")
        return {
            "episode": parts[0],
            "engine": _infer_engine(directory, parts[0], gate0),
            "gate0_passed": True,
            "target_lufs": TARGET_MASTER_LUFS,
        }
    review = editorial.load(review_path)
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
  if p.name in ['YOUTUBE_UPLOAD.md','description-en.txt','metadata.json','review.html'] and (re.search(r'Vietnamese|(?:D\d{3,}|S\d{2}E\d{2}|WC\d{3,}|DA\d{2,})-vi\.|srclang\s*=\s*["\']vi',p.read_text('utf8'),re.I) or vi.search(p.read_text('utf8'))):raise ValueError(f'Unexpected publication language in {p.name}')
 result=dict(market=policy['audience_market'],language='en-US',target_lufs=TARGET_MASTER_LUFS,streams=tracks,sidecars=sorted(sidecars),
             viewer_titles=check_overlay_cues(directory))
 if growth:result["growth_review"]=growth
 return result
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('directory',type=Path);parser.add_argument('--ffprobe',type=Path);args=parser.parse_args()
 probe=args.ffprobe or os.environ.get('FFPROBE_PATH') or (BUNDLED_FFPROBE if BUNDLED_FFPROBE.is_file() else None) or shutil.which('ffprobe') or BUNDLED_FFPROBE
 print(json.dumps(check(args.directory,probe),indent=2))
