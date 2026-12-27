import csv
import http.cookiejar
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

MIN_LAT, MAX_LAT = 37.4740, 37.5580
MIN_LON, MAX_LON = 126.9010, 127.0190

SEMAS_ZIP = CACHE_DIR / "semas_20260930.zip"
SEMAS_OUT = CACHE_DIR / "kr_semas_stores.json"
BLD_OUT = CACHE_DIR / "kr_bld_registry.json"


def fetch_semas_stores():
    if SEMAS_OUT.exists() and SEMAS_OUT.stat().st_size > 500_000:
        data = json.loads(SEMAS_OUT.read_text(encoding="utf-8"))
        print(f"[cache] kr_semas_stores.json reused ({len(data)} stores)")
        return len(data)

    if not SEMAS_ZIP.exists() or SEMAS_ZIP.stat().st_size < 100_000_000:
        print("[semas] Initializing session on data.go.kr 15083033...")
        cj = http.cookiejar.CookieJar()
        op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
        op.addheaders = [
            ("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"),
            ("Referer", "https://www.data.go.kr/data/15083033/fileData.do"),
        ]
        op.open("https://www.data.go.kr/data/15083033/fileData.do", timeout=20).read(100)
        meta_url = (
            "https://www.data.go.kr/tcs/dss/selectFileDataDownload.do"
            "?publicDataPk=15083033&publicDataDetailPk=uddi:86f46f63-829a-46c1-abdd-d8e66846b6da"
        )
        d1 = json.loads(op.open(meta_url, timeout=20).read().decode("utf-8"))
        atch = d1["atchFileId"]
        sn = str(d1["fileDetailSn"])
        nm = (
            d1.get("dataSetFileDetailInfo", {}).get("dataNm")
            or d1.get("dataSetFileDetailInfo", {}).get("publicDataSj")
            or "소상공인시장진흥공단_상가(상권)정보"
        )
        lim_req = urllib.request.Request(
            "https://www.data.go.kr/cmm/cmm/check-limit.json",
            data=urllib.parse.urlencode({"atchFileId": atch, "fileDetailSn": sn}).encode("utf-8"),
            headers={"X-Requested-With": "XMLHttpRequest"},
        )
        lim = json.loads(op.open(lim_req, timeout=15).read().decode("utf-8"))
        if lim.get("needCaptcha"):
            print("[semas] BLOCKED: data.go.kr returned needCaptcha=true. Stopping without bypass.")
            sys.exit(2)

        dl_url = (
            f"https://www.data.go.kr/cmm/cmm/fileDownload.do"
            f"?atchFileId={atch}&fileDetailSn={sn}&dataNm={urllib.parse.quote(nm)}"
        )
        print(f"[semas] Streaming ZIP from data.go.kr ({nm})...")
        t0 = time.time()
        tmp_zip = SEMAS_ZIP.with_suffix(".zip.part")
        with op.open(dl_url, timeout=120) as resp, open(tmp_zip, "wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            got = 0
            last_pct = -1
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                got += len(chunk)
                if total > 0:
                    pct = int(got * 100 / total)
                    if pct >= last_pct + 20:
                        print(f"[semas]   {pct}% ({got/1e6:.1f} / {total/1e6:.1f} MB, {time.time()-t0:.1f}s)")
                        last_pct = pct
        tmp_zip.replace(SEMAS_ZIP)
        print(f"[semas] Downloaded ZIP: {SEMAS_ZIP.stat().st_size/1e6:.1f} MB in {time.time()-t0:.1f}s")
    else:
        print(f"[cache] Reusing {SEMAS_ZIP.name} ({SEMAS_ZIP.stat().st_size/1e6:.1f} MB)")

    # Extract only Seoul CSV from ZIP using streaming reader
    stores = []
    with zipfile.ZipFile(SEMAS_ZIP, "r") as zf:
        names = zf.namelist()
        # Handle CP949-encoded filenames inside Korean government ZIPs cleanly
        seoul_entry = None
        for nm in names:
            decoded_nm = nm
            try:
                decoded_nm = nm.encode("cp437").decode("cp949")
            except Exception:
                pass
            if "서울" in decoded_nm or "서울" in nm or "SEOUL" in nm.upper():
                if decoded_nm.lower().endswith(".csv") or nm.lower().endswith(".csv"):
                    seoul_entry = nm
                    print(f"[semas] Found Seoul CSV entry: {decoded_nm}")
                    break
        if not seoul_entry:
            raise RuntimeError(f"Could not locate Seoul CSV in ZIP: {names[:15]}")

        with zf.open(seoul_entry, "r") as raw:
            sample = raw.read(4096)
            enc = "utf-8-sig"
            try:
                sample.decode("utf-8-sig")
            except UnicodeDecodeError:
                enc = "cp949"
        print(f"[semas] Parsing Seoul CSV (encoding={enc})...")

        with zf.open(seoul_entry, "r") as raw:
            text_stream = io.TextIOWrapper(raw, encoding=enc, errors="replace", newline="")
            reader = csv.DictReader(text_stream)
            headers = reader.fieldnames or []
            print(f"[semas] Columns ({len(headers)}): {headers[:15]} ... {headers[-6:]}")

            total_rows = 0
            dj_cnt = 0
            ys_cnt = 0
            for row in reader:
                total_rows += 1
                try:
                    lat = float(row.get("위도") or 0)
                    lon = float(row.get("경도") or 0)
                except ValueError:
                    continue
                if lat < MIN_LAT or lat > MAX_LAT or lon < MIN_LON or lon > MAX_LON:
                    continue

                nm_main = (row.get("상호명") or "").strip()
                if not nm_main:
                    continue
                branch = (row.get("지점명") or "").strip()
                full_name = f"{nm_main} {branch}".strip() if branch and branch not in nm_main else nm_main

                sgg = (row.get("시군구명") or "").strip()
                if sgg == "동작구":
                    dj_cnt += 1
                elif sgg == "용산구":
                    ys_cnt += 1

                # Clean building/floor/room fields
                flr_raw = (row.get("층정보") or "").strip()
                ho_raw = (row.get("호정보") or "").strip()
                rd_addr = (row.get("도로명주소") or "").strip()
                bld_nm = (row.get("건물명") or "").strip()
                lot_addr = (row.get("지번주소") or "").strip()

                stores.append({
                    "n": full_name,
                    "b": branch,
                    "c1": (row.get("상권업종대분류명") or "").strip(),
                    "c2": (row.get("상권업종중분류명") or "").strip(),
                    "c3": (row.get("상권업종소분류명") or "").strip(),
                    "sgg": sgg,
                    "dong": (row.get("법정동명") or "").strip(),
                    "adong": (row.get("행정동명") or "").strip(),
                    "rd": rd_addr,
                    "lot": lot_addr,
                    "bn": bld_nm,
                    "fl": flr_raw,
                    "ho": ho_raw,
                    "la": round(lat, 6),
                    "lo": round(lon, 6),
                })

    print(f"[semas] Parsed {total_rows} Seoul rows -> {len(stores)} in bbox (동작구={dj_cnt}, 용산구={ys_cnt})")
    SEMAS_OUT.write_text(json.dumps(stores, ensure_ascii=False), encoding="utf-8")
    return len(stores)


def _clean_val(v):
    if v is None:
        return ""
    s = str(v).strip()
    return "" if s.lower() == "null" else s


def fetch_seoul_bld_district(district_name: str):
    """Try Seoul Open Data CSV download first, then fall back cleanly to dataView.do JSON pagination."""
    referer = "https://data.seoul.go.kr/dataList/sheetView.do?infId=OA-22424&srvType=S"
    post_body = urllib.parse.urlencode({
        "srvType": "S",
        "infId": "OA-22424",
        "serviceKind": "0",
        "pageNo": "1",
        "gridTotalCnt": "60000",
        "ssUserId": "SAMPLE_VIEW",
        "strWhere": "",
        "strOrderby": "",
        "filterCol": "SGG_CD_NM",
        "txtFilter": district_name,
    }).encode("utf-8")

    try:
        print(f"[bld] Fetching OA-22424 CSV for {district_name}...")
        req = urllib.request.Request(
            "https://datafile.seoul.go.kr/bigfile/iot/sheet/csv/download.do",
            data=post_body,
            headers={"User-Agent": "Mozilla/5.0", "Referer": referer},
        )
        raw_bytes = urllib.request.urlopen(req, timeout=90).read()
        if len(raw_bytes) > 100_000 and not raw_bytes[:20].startswith(b"<html"):
            # Seoul Open Data CSV endpoint is always CP949; decode with errors="replace" so 1 bad byte never corrupts headers!
            raw_text = raw_bytes.decode("cp949", errors="replace")
            reader = csv.DictReader(io.StringIO(raw_text))
            rows = []
            for r in reader:
                if _clean_val(r.get("SGG_CD_NM")) and district_name not in _clean_val(r.get("SGG_CD_NM")):
                    continue
                rows.append(_normalize_bld_row(r))
            if len(rows) > 10_000:
                print(f"[bld]   CSV OK for {district_name}: {len(rows)} rows (cols={len(reader.fieldnames or [])})")
                return rows
            print(f"[bld]   CSV returned unexpected row count ({len(rows)}), falling back to JSON pagination...")
        else:
            print(f"[bld]   CSV unusable (len={len(raw_bytes)}), falling back to JSON pagination...")
    except Exception as e:
        print(f"[bld]   CSV failed ({e}), falling back to JSON pagination...")

    # Fallback: dataView.do JSON pagination (1000 rows per page)
    rows = []
    page = 1
    total_pages = 1
    while page <= total_pages:
        params = urllib.parse.urlencode({
            "srvType": "S",
            "infId": "OA-22424",
            "serviceKind": "0",
            "pageNo": str(page),
            "ssUserId": "SAMPLE_VIEW",
            "filterCol": "SGG_CD_NM",
            "txtFilter": district_name,
            "onepagerow": "1000",
        })
        req = urllib.request.Request(
            f"https://data.seoul.go.kr/dataList/dataView.do?{params}",
            data=b"browser1=chrome&version=131",
            headers={"User-Agent": "Mozilla/5.0", "Referer": referer},
        )
        txt = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "ignore")
        # dataView.do returns unquoted JS object keys! Safely quote keys with regex before json.loads
        m_tot = re.search(r"totalCount\s*:\s*(\d+)", txt)
        if page == 1 and m_tot:
            tot = int(m_tot.group(1))
            total_pages = (tot + 999) // 1000
            print(f"[bld]   JSON pagination {district_name}: total={tot}, pages={total_pages}")
        # Extract each {...} object inside list:[...]
        m_list = re.search(r"list:\s*\[([\s\S]*)\]\s*\}\s*$", txt.strip())
        if not m_list:
            print(f"[bld]   No list found at page {page}, stopping.")
            break
        raw_items = m_list.group(1)
        # Convert {KEY:"val",...} to strict JSON (strip trailing comma & control chars)
        raw_items = raw_items.strip().rstrip(",")
        fixed = re.sub(r'([{,])\s*([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', raw_items)
        fixed = re.sub(r",\s*$", "", fixed)
        fixed = fixed.replace("\r", " ").replace("\n", " ").replace("\t", " ")
        try:
            page_rows = json.loads("[" + fixed + "]", strict=False)
        except Exception as e:
            print(f"[bld]   JSON parse error page {page}: {e}")
            break
        for r in page_rows:
            rows.append(_normalize_bld_row(r))
        if page % 10 == 0 or page == total_pages:
            print(f"[bld]   page {page}/{total_pages} -> {len(rows)} rows")
        page += 1
    return rows


def _pick(r, *keys):
    for k in keys:
        if k in r and r[k] not in (None, "", "null"):
            return _clean_val(r[k])
    return ""


def _normalize_bld_row(r):
    # Support both API column codes (OA-22424 JSON) and exact Korean CSV headers
    sgg = _pick(r, "SGG_CD_NM", "시군구코드명", "시군구명")
    dong = _pick(r, "NA_STDG_CD_NM", "STDG_CD_NM", "새주소법정동코드명", "법정동코드명", "법정동명")
    road = _pick(r, "NA_ROAD_CD_NM", "새주소도로코드명", "도로명코드명", "도로명")
    r_mn = _pick(r, "NA_MN_LOTNO", "새주소주지번", "도로명본번", "건물본번").lstrip("0")
    r_sb = _pick(r, "NA_SUB_LOTNO", "새주소부지번", "도로명부번", "건물부번").lstrip("0")
    lot_mn = _pick(r, "MN_LOTNO", "주지번", "본번").lstrip("0")
    lot_sb = _pick(r, "SUB_LOTNO", "부지번", "부번").lstrip("0")
    plat = _pick(r, "PLAT_PLC", "대지위치")
    dng_nm = _pick(r, "DNG_NM", "동명칭", "동명")
    bld_nm = _pick(r, "BLD_NM", "BDST_NM", "건물명")
    manx = _pick(r, "MANX_SE_CD_NM", "주부속구분코드명")
    grnd_s = _pick(r, "GRND_NOFL", "지상층수")
    udgd_s = _pick(r, "UDGD_NOFL", "지하층수")
    hg_s = _pick(r, "HG", "높이")
    usg = _pick(r, "MN_USG_CD_NM", "주용도코드명")
    etc_usg = _pick(r, "ETC_USG_CN", "기타용도내용", "기타용도")
    strct = _pick(r, "STRCT_CD_NM", "구조코드명")
    roof = _pick(r, "ROOF_CD_NM", "지붕코드명")
    etc_roof = _pick(r, "ETC_ROOF_NM", "기타지붕명", "기타지붕")
    aprv = _pick(r, "USE_APRV_YMD", "사용승인일자", "사용승인일")
    bdar_s = _pick(r, "BDAR", "건축면적")

    def to_int(s):
        try:
            return int(float(s))
        except Exception:
            return 0

    def to_float(s):
        try:
            return round(float(s), 2)
        except Exception:
            return 0.0

    rno = f"{r_mn}-{r_sb}" if r_mn and r_sb else r_mn
    lno = f"{lot_mn}-{lot_sb}" if lot_mn and lot_sb else lot_mn
    year = 0
    m_yr = re.match(r"(\d{4})", aprv)
    if m_yr:
        yr = int(m_yr.group(1))
        if 1900 <= yr <= 2030:
            year = yr

    return {
        "sgg": "동작구" if "동작" in sgg else ("용산구" if "용산" in sgg else ("영등포구" if "영등포" in sgg else sgg)),
        "dong": dong,
        "rd": road,
        "rno": rno,
        "lno": lno,
        "plat": plat,
        "bn": bld_nm,
        "dn": dng_nm,
        "main": 1 if ("주" in manx or not manx) else 0,
        "gf": to_int(grnd_s),
        "uf": to_int(udgd_s),
        "hg": to_float(hg_s),
        "usg": usg,
        "eusg": etc_usg,
        "str": strct,
        "rf": roof or etc_roof,
        "yr": year,
        "ar": to_float(bdar_s),
    }


def fetch_seoul_buildings():
    if BLD_OUT.exists() and BLD_OUT.stat().st_size > 2_000_000:
        data = json.loads(BLD_OUT.read_text(encoding="utf-8"))
        has_ydp = any(r.get("sgg") == "영등포구" for r in data[:5000]) or any(r.get("sgg") == "영등포구" for r in data[-5000:])
        if len(data) >= 65000 and has_ydp:
            print(f"[cache] kr_bld_registry.json reused ({len(data)} rows, 3 districts)")
            return len(data)
        print(f"[cache] kr_bld_registry.json incomplete (rows={len(data)}, has_ydp={has_ydp}), re-fetching 3 districts...")

    all_rows = []
    for gu in ["동작구", "용산구", "영등포구"]:
        all_rows.extend(fetch_seoul_bld_district(gu))
    print(f"[bld] Saved kr_bld_registry.json: {len(all_rows)} total records")
    BLD_OUT.write_text(json.dumps(all_rows, ensure_ascii=False), encoding="utf-8")
    return len(all_rows)


def main():
    t0 = time.time()
    n_stores = fetch_semas_stores()
    n_bld = fetch_seoul_buildings()
    print(f"=== PUBLIC DATA FETCH DONE ({time.time()-t0:.1f}s): stores={n_stores}, bld_registry={n_bld} ===")


if __name__ == "__main__":
    main()
