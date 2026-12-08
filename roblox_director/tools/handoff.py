"""Build a portable render kit or exchange a checked review package with the local app."""
import argparse, hashlib, html, json, os, re, shutil, subprocess, sys, tempfile, zipfile
from pathlib import Path,PurePosixPath
ROOT=Path(__file__).resolve().parents[1]

def sha(path):
    with path.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def metadata(p,name):
    return {"path":name,"bytes":p.stat().st_size,"sha256":sha(p)}
def write_zip(dest,items,header):
    dest.parent.mkdir(parents=True,exist_ok=True)
    manifest=dict(header,files=[metadata(p,k) for k,p in sorted(items.items())])
    with zipfile.ZipFile(dest,"x",zipfile.ZIP_DEFLATED,compresslevel=5) as z:
        for k,p in items.items():z.write(p,k)
        z.writestr("manifest.json",json.dumps(manifest,ensure_ascii=False,indent=2))
    print(dest,sha(dest))
def kit(dest):
    files={p.relative_to(ROOT).as_posix():p for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and "node_modules" not in p.parts and p.suffix in {".lua",".py",".rbxlx",".md",".json",".txt",".wav",".mp3",".ogg",".flac",".ass",".png",".ttf",".ps1"} and p.relative_to(ROOT).parts[0] in {"tools","demo","assets","setup-render-pc.ps1","README.md","requirements.txt","setup_lighting.lua","capture_bridge.lua","director_timeline.lua","character_rig.lua"}}
    write_zip(dest,files,dict(format=1,kind="render-kit",channel="robolox",episode="RB012"))
def review(args):
    base=args.folder.resolve();q=base/"qa.json";qa=json.loads(q.read_text("utf8"))
    media=list(base.glob("*.mp4"))
    if len(media)!=1 or qa["sha256"]!=sha(media[0]) or qa["bytes"]!=media[0].stat().st_size or qa.get("duration_seconds",0)<=0:raise ValueError("QA and video must match")
    episode=qa["episode"]
    if not re.fullmatch(r"RB\d+",episode):raise ValueError("Expected Roblox episode")
    files={p.name:p for p in [q,media[0]]}
    for n in ("goc-may.jpg","studio-qa.json","receipt.json","capture-receipt.json","music-qa.json","voice-qa.json","story-qa.json","phu-de.jpg","so-sanh-anh.jpg","mau-doi-chieu.jpg","bieu-cam.jpg"):
        if (base/n).is_file():files[n]=base/n
    if args.full:
        for n in ("title.txt","description.txt","thumbnail.jpg"):files[n]=base/n
        if (base/"tags.txt").exists():files["tags.txt"]=base/"tags.txt"
    write_zip(args.zip,files,dict(format=1,kind="full-review" if args.full else "sample-review",channel="robolox",episode=episode,video=media[0].name))
def safe(name):
    p=PurePosixPath(name)
    return bool(re.fullmatch(r"[\w./ -]+",name) and p.parts and not p.is_absolute() and p.as_posix()==name and ".." not in p.parts and all(not Path(s).is_reserved() and not s.endswith(("."," ")) for s in p.parts))
def unpack(archive,folder):
    with zipfile.ZipFile(archive) as z:
        m=json.loads(z.read("manifest.json"))
        if m["format"]!=1 or m["channel"]!="robolox" or not re.fullmatch(r"RB\d+",m["episode"]):raise ValueError("Unexpected channel or format")
        names=[row["path"] for row in m["files"]]
        if sorted(["manifest.json",*names])!=sorted(z.namelist()) or len({n.casefold() for n in z.namelist()})!=len(z.namelist()):raise ValueError("Unlisted or duplicate entry")
        for row in m["files"]:
            n=row["path"]
            if not safe(n) or z.getinfo(n).file_size!=row["bytes"]:raise ValueError("Invalid archive entry")
            dest=folder/n;dest.parent.mkdir(parents=True,exist_ok=True)
            with z.open(n) as src,dest.open("xb") as dst:shutil.copyfileobj(src,dst)
            if sha(dest)!=row["sha256"]:raise ValueError("Hash mismatch: "+n)
        return m
def receive(args):
    assigned = os.environ.get("ABYSS_BACKGROUND_CHANNEL")
    if assigned and assigned != "robolox":
        raise ValueError("Open the Roblox workspace before importing this review.")
    app=args.app.resolve()
    with tempfile.TemporaryDirectory(dir=app) as tmp:
        stage=Path(tmp)/"verified";stage.mkdir()
        m=unpack(args.zip,stage)
        if m["kind"] not in ("full-review","sample-review"):raise ValueError("Expected review package")
        clip=m["video"];q=json.loads((stage/"qa.json").read_text("utf8"))
        if not safe(clip) or clip!=Path(clip).name or q["episode"]!=m["episode"] or q["sha256"]!=sha(stage/clip):raise ValueError("Video QA mismatch")
        if q.get("bytes")!=(stage/clip).stat().st_size or not isinstance(q.get("duration_seconds"),(float,int)) or not q["duration_seconds"]>0:raise ValueError("Invalid QA size or duration")
        revision=hashlib.sha256(json.dumps(m,sort_keys=True).encode()).hexdigest()[:8]
        folder=app/"production/episodes"/m["episode"]/"director-review"/(q["sha256"][:12]+"-"+revision)
        folder.parent.mkdir(parents=True,exist_ok=True)
        if folder.exists():
            for row in m["files"]:
                if sha(folder/row["path"])!=row["sha256"]:raise ValueError("Review directory has conflicting content")
        else:stage.rename(folder)
    print("Verified review:",folder)
    record_path=app/"production/channels/robolox/checkpoint.json"
    original=record_path.read_bytes();record=json.loads(original.decode("utf-8-sig"))
    if record["episode"]!=m["episode"]:raise ValueError("Review staged. Select the matching current episode in the app before linking it.")
    relative=lambda path:path.relative_to(app).as_posix()
    label=m["episode"]+" · Director · "+q["sha256"][:8]
    title=html.escape(record["title"])
    kind="Toàn tập" if m["kind"]=="full-review" else "Mẫu dựng"
    review_page=folder/"review.html"
    panel=f"""<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · {kind}</title><style>body{{margin:0;background:#11191b;color:#f5f4ef;font:16px system-ui}}main{{margin:auto;padding:12px;max-width:740px;text-align:center}}video{{max-height:81vh;max-width:100%;background:#000}}h1{{font-size:1.15rem;margin:.4em}}p{{color:#c6d1ce;margin:.4em 0 1em}}a{{color:#a6d5cb}}</style>
<main><h1>{title}</h1><p>{kind} · {m['episode']} · {float(q['duration_seconds']):g} giây</p>
<video controls playsinline preload="metadata" src="{html.escape(clip,quote=True)}"></video>
<p><a href="/control-room?channel=robolox#pipeline">Về checkpoint kênh</a></p></main></html>"""
    review_page.write_text(panel,"utf8")
    record["links"]={"Phòng xem Director":relative(review_page),**{k:v for k,v in record["links"].items() if k!="Phòng xem Director"}}
    for row in record["queue"]:
        if row["episode"]==m["episode"]:row["app_review"]="/"+relative(review_page)
    record["links"][label]=relative(folder/clip)
    if args.approved_full:
        if m["kind"]!="full-review":raise ValueError("Only a completed full episode can be promoted")
        required={"title.txt","description.txt","thumbnail.jpg",clip}
        if not required.issubset({r["path"] for r in m["files"]}):raise ValueError("Missing posting metadata")
        package=dict(episode=m["episode"],language=record["language"],market=record["market"],thumbnail="thumbnail.jpg",
            files=[r for r in m["files"] if r["path"] in required|{"tags.txt"}])
        (folder/"upload_manifest.json").write_text(json.dumps(package,ensure_ascii=False,indent=2),"utf8")
        record.update(master=dict(kind="full",file=relative(folder/clip),report=relative(folder/"qa.json")),upload_manifest=relative(folder/"upload_manifest.json"))
    body=(json.dumps(record,ensure_ascii=False,indent=2)+"\n").encode()
    if original!=body:
        if record_path.read_bytes()!=original:raise RuntimeError("Checkpoint changed. Retry import.")
        with tempfile.NamedTemporaryFile(dir=record_path.parent,delete=False) as f:f.write(body);name=f.name
        os.replace(name,record_path)
    for op in ("save","check"):
        subprocess.run([sys.executable,"-X","utf8",app/"scripts/channel-checkpoint.py",op,"robolox"],check=True)
if __name__=="__main__":
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest="cmd",required=True)
    for cmd in ("kit","review","verify","receive"):
        s=sub.add_parser(cmd);s.add_argument("zip",type=Path)
        if cmd=="review":s.add_argument("folder",type=Path);s.add_argument("--full",action="store_true")
        if cmd=="receive":s.add_argument("app",type=Path);s.add_argument("--approved-full",action="store_true")
    a=p.parse_args()
    if a.cmd=="kit":kit(a.zip)
    elif a.cmd=="review":review(a)
    elif a.cmd=="receive":receive(a)
    else:
        with tempfile.TemporaryDirectory() as t:
            m=unpack(a.zip,Path(t));print(m["kind"],m["episode"],len(m["files"]),"hashes OK")
