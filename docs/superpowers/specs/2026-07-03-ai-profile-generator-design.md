# AI 프로필 생성기 — 설계 문서 (Design Spec)

- **작성일:** 2026-07-03
- **상태:** 초안 (오너 검토 대기) — 아래 §2의 4개 전략 결정은 **가정값**이며 확인 필요
- **한 줄 요약:** 사용자가 셀카를 올리면 GPT Image 2 / Nano Banana Pro로 스타일 프로필 이미지를 만들어 주고, 실결제(크레딧)로 판매하는 웹앱. Next.js 16 + Supabase + Vercel.

---

## 1. 목표 (Goals)

- 셀카 몇 장 → 스타일이 적용된 고품질 프로필 이미지 배치를 생성한다.
- **실제 결제**로 크레딧을 팔고, 크레딧으로 생성한다. (스텁 아님)
- **Supabase + Vercel** 위에서 최신 프레임워크로 구현한다.
- 실패한 생성은 크레딧을 자동 환불한다(돈이 걸린 흐름의 신뢰성).

### 비목표 (Non-goals, MVP 제외)
- 동영상/움짤 프로필, 팀/기업 SSO, 모바일 네이티브 앱(웹 우선), 관리자 대시보드(최소만).
- 사용자별 모델 파인튜닝(§3 참고 — **불필요**).

---

## 2. 전략 결정 (Decisions) — ⚠️ 가정값, 오너 확인 필요

| # | 결정 | 가정값 | 근거 | 대안 |
|---|---|---|---|---|
| D1 | 타겟 시장 | **한국 우선** (ko 기본, en 대비) | 오너 한국어 사용, 경쟁·가격 벤치가 한국 | 글로벌 우선 / 동시 |
| D2 | 결제 | **페이앱(PayApp)** ✅오너 확정 | 비사업자도 온라인 결제 수령 가능, 네이티브 피드백 웹훅, 서버리스 친화, 정기결제 확장 가능. GEN1 승인 스펙과도 일치 | PortOne / Paddle |
| D3 | 수익 모델 | **선불 크레딧** | 이미지 생성 변동원가에 최적, 모델별 차등 과금 | 배치 단건 / 구독 / 혼합 |
| D4 | 포지셔닝 | **트렌디 AI프로필(SNOW/EPIK식)** | 한국 대중 시장 정면, 바이럴 | 프로 헤드샷 / 둘 다 |

> 이 4개가 바뀌면 결제 어댑터·가격·i18n·UI 카피가 달라진다. 나머지 설계는 대체로 그대로 유효.

---

## 3. 핵심 인사이트 — "파인튜닝 없는" 생성

경쟁사(SNOW/EPIK/PhotoAI)는 사용자마다 Flux/DreamBooth 모델을 **학습(30분~2시간)**시킨다. 하지만 우리가 쓰는 두 모델은 **레퍼런스 이미지 기반 편집(reference-image editing)**을 지원한다:

- **GPT Image 2**: `images.edit` + `input_fidelity: "high"` — 셀카(첫 번째 이미지)의 얼굴을 정확히 보존. 학습 불필요.
- **Nano Banana Pro**: 캐릭터 레퍼런스 최대 ~5장 융합으로 정체성 유지. 학습 불필요.

**결과:** 학습 단계가 없어 (1) 생성이 수초~수십초로 빠르고, (2) 학습 GPU 비용이 없고, (3) 아키텍처가 단순하다(“학습 대기” 상태 불필요). 이건 경쟁 우위이자 구현 단순화 포인트다.

---

## 4. MVP 범위 (Scope)

### 포함 (In)
1. 랜딩(ko) — 스타일 갤러리 + before/after 샘플
2. 로그인 — Supabase Auth, **카카오(주)** + 구글. "생성 시작" 시점에만 로그인 요구
3. 셀카 업로드 10~15장 + 인플로우 품질 체크(정면/조명/단독 얼굴), Storage 비공개 버킷
4. 스타일 프리셋 선택(런칭 8~12개, 인텐트별 그룹) + 비율(1:1 / 4:5)
5. **무료 미리보기** — 저가 모델(`gemini-3.1-flash-image`)로 워터마크·저해상 2~4장, 결제 전
6. 크레딧 구매 — **페이앱 결제**(카드/네이버페이/계좌이체 등), 피드백 웹훅으로 크레딧 멱등 지급
7. 크레딧 원자적 차감 + 잡 큐잉(Vercel Queues)
8. 비동기 워커(Fluid Compute)가 HD 배치(20~40장) 생성 → Storage
9. **Realtime** 진행률 → 결과 갤러리 → HD 다운로드, 1년 재다운로드
10. 동의·연령 게이트(업로드 얼굴 본인 확인), AI 생성 고지

### 제외 (Out, 후속)
- 구독/정기결제, 프로 헤드샷 SKU, PortOne 전환, 속도 업셀(익스프레스), 공개 쇼케이스 갤러리, 리롤 변형 고급 기능.

---

## 5. 핵심 사용자 흐름 (Happy Path)

1. 랜딩(ko)에서 스타일 예시·before/after 확인 → "내 프로필 만들기"
2. 카카오 로그인(구글 보조)
3. 셀카 10~15장 업로드 → 품질 체크(불량 반려) → 비공개 버킷 저장
4. 성별 옵션 + 스타일 프리셋 + 비율 선택
5. **무료 미리보기 2~4장**(저가 모델, 워터마크·저해상) 즉시 생성 — "나를 봤다" 전환 훅
6. 크레딧 구매(페이앱) → 피드백 웹훅 멱등 지급
7. 크레딧 차감 + 잡 큐 → **실시간 진행률(ETA)** → 워커가 HD 배치 생성
8. 갤러리에서 HD 다운로드(워터마크 없음), 실패 시 크레딧 자동 환불

---

## 6. 아키텍처 (End-to-End)

```
[브라우저 Next.js16/RSC]
   │  ├─ 로그인: @supabase/ssr (browser+server+middleware, 비대칭 JWT, getClaims)
   │  ├─ 업로드: 서버액션이 발급한 signed upload URL → Storage user-uploads/{uid}/
   │  └─ 상태 구독: Supabase Realtime (private channel)
   ▼
[서버 (Vercel Fluid Compute, Node 런타임)]
   ├─ 서버액션: zod 검증 → (트랜잭션) credits_ledger 차감 + generation_jobs INSERT(queued)
   │            → Vercel Queue publish(job_id, idempotency=job_id)
   ├─ 큐 워커(push, maxDuration 300~800s):
   │     status=processing → AI Gateway 호출(gpt-image-2 / gemini-3-pro-image)
   │     → 결과 Storage generated/{uid}/ 저장(secret key) → status=done
   │     → 실패 시 status=failed + refund 원장
   └─ 페이앱 피드백 웹훅(Route Handler):
         linkkey/linkval 검증 → pay_state·price 확인 → orders + credits_ledger(purchase) 멱등 INSERT(mul_no dedupe) → 본문 "SUCCESS" 응답
   ▼
[Supabase] Postgres(RLS) + Storage(2 비공개 버킷) + Realtime
   └─ generation_jobs AFTER UPDATE 트리거 → realtime.broadcast_changes → 클라 UI 갱신
```

핵심 원칙:
- **인라인 생성 금지.** 생성은 반드시 큐+워커 비동기. (`after()`/`waitUntil`은 재시도 없음 → 사용 금지)
- **크레딧 위조 불가.** 원장/잡/주문은 클라 write 금지, 서버(secret key)만 기록. RLS는 SELECT own만.
- **멱등성.** 페이앱 피드백은 `mul_no`(provider_payment_id) UNIQUE로 재시도 무해(반드시 본문 "SUCCESS" 응답, 리다이렉트 금지). 잡은 `job_id` 멱등키.

---

## 7. 데이터 모델 (Supabase Postgres, 전부 RLS)

```sql
-- 프로필
profiles(
  id uuid PK references auth.users, display_name text, avatar_url text,
  locale text default 'ko', credit_balance int default 0, -- 트리거로 유지(캐시)
  created_at timestamptz default now()
)

-- 크레딧 원장 (append-only, 잔액의 진실원본)
credits_ledger(
  id bigint PK generated always as identity,
  user_id uuid not null,
  delta int not null,                       -- +구매/+보너스/-차감/-환불
  reason text not null check (reason in ('purchase','generation_debit','refund','signup_bonus','admin_adjust')),
  job_id uuid null, order_id uuid null,
  provider_payment_id text null unique,     -- 결제 멱등키
  created_at timestamptz default now()
)
-- BEFORE INSERT 트리거: 차감으로 잔액<0 되면 거부. AFTER INSERT: profiles.credit_balance 갱신.

-- 생성 잡
generation_jobs(
  id uuid PK default gen_random_uuid(),
  user_id uuid not null,
  status text not null default 'queued' check (status in ('queued','processing','done','failed')),
  model text not null check (model in ('gpt_image_2','nano_banana_pro','nano_banana_flash')),
  style_preset_id uuid, aspect_ratio text, image_count int,
  source_object_paths text[], output_object_paths text[],
  credits_cost int not null, error text,
  created_at timestamptz default now(), started_at timestamptz, completed_at timestamptz
)

-- 주문
orders(
  id uuid PK default gen_random_uuid(),
  user_id uuid not null,
  provider text not null check (provider in ('payapp','portone')),
  provider_payment_id text not null,        -- 페이앱 mul_no
  amount_minor int not null, currency text not null default 'KRW',
  credits_granted int not null,
  status text not null check (status in ('pending','paid','failed','refunded')),
  raw_payload jsonb, created_at timestamptz default now(),
  unique(provider, provider_payment_id)
)

-- 스타일 프리셋
style_presets(
  id uuid PK, slug text unique, name_ko text, name_en text,
  intent text,                              -- 'trendy' | 'corporate' | 'seasonal' ...
  prompt_template text, preview_url text,
  default_model text, credits_cost int, is_active boolean default true,
  sort_order int
)
```

**RLS 요약:** `profiles/generation_jobs/credits_ledger/orders` → SELECT `user_id = auth.uid()`만. INSERT/UPDATE/DELETE는 클라 전면 금지(서버 secret key만). `style_presets`는 `is_active` 공개 SELECT.

---

## 8. 이미지 모델 전략

| 용도 | 모델 | 파라미터 |
|---|---|---|
| 무료 미리보기(저가) | `gemini-3.1-flash-image` (Nano Banana 2) | 512px, 워터마크 오버레이, 2~4장 |
| **본인 셀카 편집 기본(안전)** | **`gpt-image-2`** | `images.edit`, 셀카 첫 이미지, quality low(미리보기)/medium/high(HD), 1024×1536. ⚠️ `input_fidelity` **미지원**(M0에서 400) — 레퍼런스만으로 신원 보존 양호 |
| 프리미엄 화질 티어 | `gemini-3-pro-image` (Nano Banana Pro) | 캐릭터 레퍼런스 ~5장, 1K/2K, 1:1·4:5 |

- **접근:** 전부 **Vercel AI Gateway** 경유(`openai/gpt-image-2`, `google/gemini-3-pro-image`) — 키 한 개, 통합 과금.
  - GPT Image 2: `generateImage` (또는 편집 파라미터가 게이트웨이에서 안 열리면 OpenAI SDK `images.edit` 직접 폴백)
  - Gemini: `generateText` 후 `result.files`에서 이미지 추출
- **정책 주의:** Nano Banana Pro는 2026-02 face/outfit-swap 규제 강화 → **본인 얼굴 편집 거부 가능성**. → **빌드 초기에 컴플라이언스 실측 테스트** 후에만 실인물 경로에 투입. 실패 시 GPT Image 2 단독으로 진행.
- **SynthID:** Gemini 출력에 항상 삽입(제거 불가) → AI 생성 고지로 대응.
- **⚠️ M0 실측 반영(2026-07-03):** GPT Image 2 편집 확인 완료(신원 보존·품질 양호, 거부 0). 단 **생성 1장당 75~172초**(기본 품질) → 배치를 순차 생성하면 비현실적. **병렬 팬아웃 + OpenAI Tier 상향(기본 5 img/min) + 미리보기는 quality:low + 완료분 스트리밍**으로 대응. Nano Banana는 **Google billing 활성화 필요**(무료 티어 limit:0)로 현재 미검증. 상세: `docs/superpowers/spikes/2026-07-03-m0-findings.md`.

---

## 9. 결제 (페이앱 / PayApp)

- **선택 이유:** 비사업자(개인)도 온라인 결제 수령 가능(사업자등록 없이 시작), 네이티브 서버-투-서버 피드백(웹훅), Vercel Route Handler에 바로 맞는 폼-POST REST, 정기결제(정기결제 명령) 확장 가능.
- **어댑터:** `PaymentProvider` 인터페이스(`createCheckout`, `verifyFeedback`, `refund`)로 추상화. 페이앱 먼저, 필요 시 PortOne 추가.
- **결제 요청:** 서버에서 `pending` 주문 생성 → `POST https://api.payapp.kr/oapi/apiLoad.html` (`cmd=payrequest`, `userid`, `linkkey/linkval`, `goodname`, `price`(≥₩1,000), `feedbackurl`, `returnurl`, `var1=order_id`) → 응답 `payurl`로 리다이렉트(또는 `smsuse=y` SMS 발송), `mul_no` 저장.
- **크레딧 지급(멱등):** 피드백 웹훅 Route Handler → `userid`+`linkkey`+`linkval` 검증 → `pay_state` 완료 & `price` 일치 확인 → `var1`/`mul_no`로 주문 조회 → 한 트랜잭션에서 `orders`(paid) + `credits_ledger`(purchase) INSERT, `mul_no` UNIQUE로 재시도 무해 → **본문 `SUCCESS` + HTTP 200**(302 리다이렉트 금지, 아니면 미전달).
- **보안:** `returnurl`(클라)에서는 **절대 지급 금지** — 지급은 인증된 피드백 웹훅에서만. `linkkey/linkval`·`userid`는 서버 env 전용.
- **환불:** `cmd=paycancel`(부분취소 지원) → 보상 음수 원장(`reason='refund'`).
- **정산/수수료:** 정산 D+5 기본(D+1/D+3 옵션, 추가비용). **비사업자** 카드/간편결제 **4.0%**, 계좌이체 2.3%, 가상계좌 ₩220/건. (사업자 전환 시 카드 1.9~3.4%로 절감)
- **SDK:** 공식 SDK 없음(폼-POST + 피드백). 커뮤니티 `payapp-core`(비공식, 신규) 참고 가능하나 직접 구현이 간단.
- **⚠️ 런칭 전 페이앱에 직접 확인:** (1) 페이앱라이트(오프라인) 종료(2025-03)와 무관하게 **온라인 비사업자 카드결제가 현재도 제공되는지**, (2) **디지털 크레딧이 업종심사 통과 가능한지(보증보험 요구 여부, ~3~5영업일)**, (3) 비사업자는 **카카오페이 미지원 가능성**.

---

## 10. 비동기 잡 시스템

- **디스패치:** 서버액션에서 크레딧 차감 + 잡 INSERT를 **한 트랜잭션**으로(큐 실패해도 크레딧 없이 잡 생성되지 않음). 이후 Vercel Queue publish(멱등키=job_id).
- **워커:** push 모드 Fluid Compute 함수(`maxDuration` 300s 기본, Pro 800s). processing→모델 호출→Storage 저장→done/failed(+환불).
- **상태 푸시:** `generation_jobs` 트리거 → `realtime.broadcast_changes` → 사용자 private 채널. 클라는 TanStack Query 폴링 폴백.
- 다단계(업스케일/변형/모더레이션)로 커지면 Vercel Workflows로 승격.

---

## 11. 기술 스택 (검증된 최신, 2026-07)

- **프론트/앱:** Next.js 16 (App Router, Turbopack 기본), React 19, TypeScript, `vercel.ts`(@vercel/config/v1)
- **UI:** Tailwind CSS v4 + shadcn/ui(new-york), TanStack Query, zod, next-intl(ko 기본/en)
- **AI:** Vercel AI SDK 7 (`ai@7`) + `@ai-sdk/gateway` (+ 폴백 `@ai-sdk/openai`, `@google/genai`)
- **백엔드:** Supabase(@supabase/ssr, 비대칭 JWT + `sb_publishable_`/`sb_secret_` 키, Postgres+RLS, Storage, Realtime)
- **컴퓨트:** Vercel Fluid Compute + Vercel Queues
- **결제:** 페이앱(PayApp, 어댑터) → 필요 시 PortOne. 폼-POST REST(`api.payapp.kr/oapi/apiLoad.html`) + 피드백 웹훅. 공식 SDK 없음
- **연동:** 공식 Supabase–Vercel 마켓플레이스 통합(환경변수 자동 주입), APAC 리전 고정

---

## 12. 보안 · 개인정보 · 정책

- **PIPA(생체정보):** 업로드 얼굴 = 민감정보. 명시적 동의, 처리·보관 고지, 보관기간 제한, 국외이전(미국 OpenAI/Google) 동의 필요.
- **동의·연령 게이트:** "본인 사진임/권리 있음" 체크, 미성년 차단, 거부 시 친절한 재시도 안내.
- **모더레이션:** GPT Image 2 `moderation:"auto"` 유지. OpenAI Org Verification·Tier1+ 사전 완료.
- **AI 고지 + SynthID:** 모든 출력에 AI 생성 표시.
- **키 관리:** `sb_secret_*`·모델·결제 시크릿은 서버 전용(절대 `NEXT_PUBLIC` 금지). 환경별 Supabase 프로젝트 분리.

---

## 13. 단가 · 가격 스케치 (⚠️ 조심 필요)

- **원가(COGS):** GPT Image 2 medium ≈ $0.05/장, Nano Banana Pro ≈ $0.134/장. 배치 20~40장 ≈ $1~5 + 페이앱 수수료(비사업자 4.0%, 사업자 전환 시 1.9~3.4%).
- **시장가:** 한국은 ₩3,300~6,600(~$2.5~5)/배치 기대 → **마진 얇음**. 대응:
  - 미리보기는 최저가 모델(flash 512px)로.
  - HD 배치는 medium 기본, high는 별도 크레딧.
  - 크레딧 단가는 항상 (모델원가 + PG수수료 + 마진)을 커버하도록 역산.
- 이 부분은 오너와 **가격표를 별도 확정**해야 함(런칭 전 필수).

---

## 14. 리스크 & 완화

| 리스크 | 완화 |
|---|---|
| Nano Banana 본인얼굴 편집 거부 | 빌드 초기 실측 테스트, 실패 시 GPT Image 2 단독 |
| 단가 역전(마진 음수) | 미리보기 저가모델, 크레딧 역산, Batch 티어 검토 |
| PIPA/동의 미비 | 동의·고지·보관정책 사전 설계, 법무 검토 |
| 페이앱 업종심사/비사업자 확인 | 런칭 전 온라인 비사업자 카드결제·디지털재화 업종심사·보증보험 여부 직접 확인 |
| 비동기 실패 시 과금 | 원자적 차감+잡, 멱등 웹훅, 실패 자동환불 |
| 플랫폼 beta 의존 | Queues/Realtime 대안(pg_cron) 백업 인지 |

---

## 15. 오픈 퀘스천 (오너 결정)

1. **§2의 D1~D4** 4개 전략 결정 확정(현재 가정값).
2. 두 모델을 사용자에게 "화질 티어"로 노출할지, 프리셋별 내부 라우팅할지.
3. 무료 미리보기 장수(전환 vs 원가).
4. 런칭 스타일 프리셋 개수/테마.
5. 가격표(크레딧 팩 구성, ₩ 단가).
6. 사업자등록 진행 여부/시점(비사업자 4.0% → 사업자 1.9~3.4% 수수료 절감, 지속 판매 시 법적으로 필요).

---

## 16. 구현 단계 (writing-plans 입력용)

- **M0 타당성 게이트: ✅ 통과 (2026-07-03).** GPT Image 2가 실제 셀카를 거부 없이 3스타일 모두 실사급으로 리스타일 확인(신원 보존 양호). Nano Banana는 Google billing 필요로 미검증(주력 아니므로 비블로커). 상세: `docs/superpowers/spikes/2026-07-03-m0-findings.md`. → **P0 진행 가능.**
- **P0 기반:** Next.js16 + Supabase 스캐폴딩(일부 완료: `supabase init`, git init, Next.js16, `@supabase/ssr @supabase/supabase-js zod`, build green), Vercel/Supabase 연동, 스키마+RLS 마이그레이션, Auth(카카오/구글)
- **P1 업로드:** signed upload, 품질 체크, Storage 버킷/RLS
- **P2 생성 파이프라인:** AI Gateway 연동, 큐+Fluid 워커, Realtime 상태, 무료 미리보기
- **P3 결제:** Paddle 어댑터, 체크아웃, 웹훅 멱등 지급, 크레딧 원장/차감/환불
- **P4 제품화:** 스타일 프리셋, 갤러리/다운로드, 동의·고지, i18n, 가격 UI
- **P5 하드닝:** 정책 실측 테스트, 부하/동시성, 관측성, 런칭 체크리스트

---

## 부록 A. 참고 모델/제품 사실 (2026-07 검증)

- GPT Image 2: `gpt-image-2` (snapshot `gpt-image-2-2026-04-21`), Gateway `openai/gpt-image-2`. medium ≈ $0.05, high ≈ $0.21/장. `input_fidelity:high` 얼굴 보존.
- Nano Banana Pro: `gemini-3-pro-image`, Gateway `google/gemini-3-pro-image`. $0.134(1K/2K). 저가형 `gemini-3.1-flash-image` ≈ $0.067. SynthID 강제.
- 결제: 페이앱(payapp.kr) — 비사업자 온라인 결제 수령 가능(4.0%), REST 폼-POST(`api.payapp.kr/oapi/apiLoad.html`, `cmd=payrequest`) + 피드백 웹훅(응답 본문 `SUCCESS`). Stripe는 한국 사업자 직접 가입 불가.
- Vercel AI SDK는 **v7**이 현재(브리핑의 v6 아님).
