# AI 프로필 생성기 (AI Profile Generator)

셀카를 올리면 AI가 스타일이 적용된 프로필 이미지를 만들어 주는 웹앱. 크레딧 기반 실결제(페이앱)로 판매. 한국 우선, i18n 대비.

> **상태:** 개발 진행 중 (WIP). **P0 (기반 + 인증)**, **P1 (업로드 + 스토리지)** 완료 · 검증됨. P2(생성 파이프라인) / P3(결제) / P4(제품화) 예정.

## ✨ 무엇을 하나

- 셀카 10~15장 업로드 → 브라우저 품질 검사(얼굴 수 / 밝기 / 정면도)
- **GPT Image 2**(주력, 본인 셀카 편집) + **Nano Banana Pro**(프리미엄 티어) 로 스타일 프로필 생성 *(P2)*
- 크레딧 충전(페이앱 실결제) → 크레딧 차감으로 생성 *(P3)*
- PIPA 동의·연령 게이트, AI 생성 고지

## 🧱 기술 스택

| 영역 | 사용 |
|---|---|
| 프레임워크 | Next.js 16 (App Router, Turbopack), React 19, TypeScript 5 |
| 스타일 | Tailwind CSS v4, next-intl (ko 기본 / en) |
| 백엔드 | Supabase (Postgres + RLS, Auth, Storage, Realtime) — `@supabase/ssr` |
| 검증/테스트 | zod v4, Vitest (+ @testing-library/react, jsdom), 라이브 클라우드 통합 테스트 |
| 배포 | Vercel (Fluid Compute, APAC `icn1`) |
| 결제 | 페이앱 (PayApp) — 어댑터 패턴 *(P2/P3)* |

## 🔐 보안 / 시크릿

**이 저장소에는 어떤 시크릿도 포함되어 있지 않습니다.**

- 모든 `.env*` 는 `.gitignore` 처리됨 (`.env.example`의 빈 플레이스홀더만 추적).
- Supabase secret key / OpenAI / Gemini / OAuth 시크릿은 커밋·히스토리 어디에도 없음.
- 데이터는 Postgres/Storage **RLS**로 보호 (라이브 통합 테스트로 교차 유저 격리 검증).

### 로컬 실행

```bash
npm install
cp .env.example .env.local   # 값 채우기 (아래 참고)
# Supabase 마이그레이션 적용: supabase db push
npm run dev
```

`.env.local` 에 필요한 값 (Supabase Dashboard → Project Settings → API Keys):

```
NEXT_PUBLIC_SUPABASE_URL=https://<your-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
SUPABASE_SECRET_KEY=sb_secret_...        # 서버 전용, 절대 클라이언트 노출 금지
NEXT_PUBLIC_APP_URL=http://localhost:3000
OPENAI_API_KEY=sk-...                    # P2 생성용
```

## ✅ 검증 상태

```
npm run typecheck   # exit 0
npm run lint        # exit 0
npm test            # exit 0  — 라이브 클라우드 RLS/Storage 통합 테스트 포함
npm run build       # exit 0
```

- **DB 스키마 + RLS + 트리거** (크레딧 원장 · 생성 잡 · 주문) — 라이브 클라우드에서 동작 검증
- **머니 무결성**: 크레딧 잔액 컬럼 클라이언트 쓰기 차단(컬럼 스코프 GRANT), 차감 가드 동시성 방어(advisory lock)
- **스토리지 격리**: 유저별 비공개 버킷 RLS (교차 유저 읽기/쓰기/리스팅 차단, 8/8 라이브 테스트)
- **인증**: 카카오/구글 OAuth, 세션 미들웨어, 오픈 리다이렉트(CWE-601) 방어

## 📐 설계 문서

- 설계 스펙: [`docs/superpowers/specs/`](docs/superpowers/specs/)
- 구현 계획 (마일스톤별): [`docs/superpowers/plans/`](docs/superpowers/plans/)
- M0 타당성 검증: [`docs/superpowers/spikes/`](docs/superpowers/spikes/)

## 📄 라이선스

미정 (TBD).

---

*계획 기반 개발(구현 → 적대적 리뷰 → 수정) 방식으로 구축. 각 마일스톤은 독립적으로 테스트·검증됨.*
