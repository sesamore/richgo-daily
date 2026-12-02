# 관심부동산 일일 수집 — 리치고판 (GitHub Actions)

매일 22:50(KST)에 리치고(m.richgo.ai) 공개 MCP 서버로 매물을 수집해 엑셀·호가이력을 갱신합니다. 실패하면 23:25에 다시 시도합니다.

수집 조건: 매매 / 아파트 / 50세대 이상 / 최저호가 14억 이하 / 전용 63㎡ 이상 / 3.5급지 이상(급지는 `pipeline/build_daily.py` 기준)

## 데이터 출처와 아실판과의 차이
- 리치고 MCP 서버(`https://m.richgo.ai/api/mcp`, 인증 없음, IP당 10분 120회)의 `search_apartments`·`get_apartment_overview` 를 씁니다.
- 리치고 MCP에는 동 단위 단지 목록이 없어, 대상 단지는 `data/danji_seed.tsv`(아실판 수집 이력의 단지 + 직접 추가한 단지, 구로구·동대문구·은평구 증산동·성북구 길음동 제외)로 정합니다. 단지를 추가하려면 이 파일에 행을 넣으세요. 아실 코드가 없는 단지는 `rg-리치고ID` 로 적고 `danji_map.tsv` 에도 같은 행을 넣으면 검색 없이 바로 수집합니다.
- 단지 ID는 `data/danji_map.tsv` 에 캐시합니다. 리치고 지번 주소의 동이 시드와 다르면 `-` 로 두고 제외합니다.
- 리치고는 평형별 **매물 수·최저·최고 호가**만 줍니다. 그래서 아실판과 달리 매물별 동·층·설명이 없고, 방 개수 판정도 하지 않습니다. 매물 수는 그 평형 전체 매물 수입니다(14억 초과 매물 포함). 설명 칸에는 평형·리치고 시세·최근 실거래를 적습니다.

## 구성
| 경로 | 내용 |
|---|---|
| `.github/workflows/daily.yml` | 22:50 실행, 23:25 재시도(그날 결과가 있으면 건너뜀), 수동 실행 |
| `collector/collect.mjs` | 리치고 수집기 (출력은 아실판과 같은 19열) |
| `pipeline/build_daily.py` | 엑셀·호가이력 빌드 |
| `pipeline/diff_report.py` | 전일 대비 분석 (신규·사라짐·최저호가 하락 상위 5·급지별) |
| `data/danji_seed.tsv` · `data/danji_map.tsv` | 대상 단지 · 리치고 단지 ID 캐시 |
| `data/history.tsv` · `data/groups/` · `data/latest.json` · `data/reports/` | 호가이력 · 날짜별 원자료 · 최신 요약 · 날짜별 보고서 |

엑셀은 매일 **Releases**(`d-YYYY-MM-DD`)에 `관심부동산_YYYYMMDD.xlsx`(GitHub에서는 `_YYYYMMDD.xlsx`)와 같은 내용의 `richgo_YYYYMMDD.xlsx` 로 올라갑니다.

## 처음 한 번
- **Settings → Actions → General → Workflow permissions** 에서 **Read and write permissions** 를 선택합니다.
- **Actions** 탭 → `관심부동산 일일 수집 (리치고)` → **Run workflow** 로 시험 실행합니다. 첫 실행은 단지 ID를 찾느라 약 50분, 이후는 약 25분 걸립니다.
- `HTTP 403`/`수집 결과 0건`: 리치고가 해외 서버 접속을 막는 경우입니다. `HTTP 429`가 반복되면 `RICHGO_INTERVAL_MS` 를 늘립니다.
