# L-001: Run AWSops on a Local Mac for a Single Operator / 맥 로컬 실행 (1인 운영 · 고정비 0)

> Local-line decision record. Originally **ADR-010** on the v1 line (branch `SeongWooJo/awsops-mac-연결`);
> numbered L-001 here because upstream v2 ADR numbers (001–023, kept in the private upstream repo) are
> taken — upstream ADR-010 is a different decision. `ADR-NNN` references below mean the **v1 line's** ADRs.

## Status: Accepted (2026-11-28) / 상태: 승인됨

## Summary (English)

Run the v1 dashboard (Next.js + Steampipe + Powerpipe) on the operator's own Mac, bound to
`127.0.0.1`, instead of the EC2 + ALB + Cognito stack. We knowingly give up multi-user access and
24/7 operation to bring the fixed cost to $0. To keep the security posture defensible we (1) use
short-lived IAM Identity Center sessions and per-account **view-only** roles instead of long-lived
keys (interim: a long-lived key may only assume a read-only role), (2) keep collection, retention
and alerting inside AWS (a monitoring account) and treat the Mac as a viewer, and (3) keep the AI
**read-only** — no AgentCore gateway tools, no write actions. v1-local is transitional: inventory,
monitoring, cost, security/compliance, integrations and network diagrams move to the upstream v2 web
(`aws-samples/sample-awsops`) run in a thin, env-gated **local mode** (local Postgres, local inventory
sync, local job runner; Cognito/IAM-DB-auth/SQS/Secrets Manager swapped out). An enterprise deployment
would put the same structure back in the cloud (upstream v2: ECS Fargate + Aurora).

## Context / 컨텍스트

**v1 의 전제.** v1 은 「팀이 브라우저로 같이 쓰는 상시 운영 서버」로 설계됐다 — EC2 한 대(t4g.2xlarge)
+ ALB + Cognito 로그인, 사용자별 대화 이력, 관리자 목록, 주간/월간 자동 진단, SNS 알림, EC2 인스턴스
역할 기반 자격증명(`credential_source = Ec2InstanceMetadata`), VPC 안 Lambda 가 EC2 의 Steampipe
(:9193)에 사설 IP 로 붙는 AI 도구(ADR-005). 설계대로 켜 두면 서울 기준 월 약 $380 이다.

**실측 (2026-09 샌드박스 계정에 v1 을 실제 배포했던 기록 · CloudTrail/CloudWatch).**
- 설치(01 → 02 → 03 → 05 → 06a)는 약 80분. 게이트웨이 · 도구 Lambda(06b~06f)는 만들지 않았다.
- 켜져 있던 약 34시간 동안 CPU 는 설치 구간 최고 24.7%, 그 뒤 평균 0.3%.
- Bedrock 호출 0건 — AI 기능은 쓰이지 않았다.
- 보는 사람이 없어도 캐시 워머가 시간당 약 500건(총 17,750건)의 AWS 조회를 했다. 권한 거부는
  KMS 키 교체 상태 · Macie · SecurityHub 몇 건뿐 — 데이터 화면은 거의 다 동작했다.
- Cost Explorer 는 조직 SCP 로 거부됐다.

**목적.** 운영자 한 명이 ① 서비스 계정들에 제로 트러스트 구조를 구현하고 ② 그 계정별 모니터링을
한 곳에서 모아 ③ 비용 추정 · 인스턴스 · 로그를 보고 ④ 그것을 컨텍스트로 AI 분석을 하는 것.
클라우드 호스팅 비용을 낼 수 없다.

**선례.** 2026-11 조사 기준 v1 을 맥/로컬에서 돌린 공개 포크는 없다. 원본은 v2(Terraform · ECS
Fargate · Aurora)로 옮겨 갔고 v1 코드는 원본에서 제거됐다(2026-07-12).

**원본 AI 의 실제 권한 (조사 결과).** 문서는 「모든 Lambda 는 읽기 전용」(`agent/lambda/CLAUDE.md`)
이라 하지만:
- 전용 도구들은 실제로 읽기 위주다(쓰기는 Reachability 경로 생성 · Logs Insights 쿼리 시작/중지 정도).
- 그러나 Ops 게이트웨이의 `call_aws`(`agent/lambda/aws_core_mcp.py:47-90`)는 허용 목록 없이
  **어떤 boto3 메서드든** 실행한다.
- 도구 Lambda 역할(`scripts/06c-setup-agentcore-tools.sh:50-77`)은 `ec2:*` · `eks:*` · `ecs:*` ·
  `ecr:*` · `logs:*` · `cloudwatch:*` · `cloudtrail:*` · `dynamodb:*` · `network-firewall:*` +
  `AmazonVPCFullAccess` 를 준다.
- 에이전트 시스템 프롬프트(`agent/agent.py`)에 읽기 전용 지시가 없고 사람 승인 단계도 없다.
- 결과: 기준(호스트) 계정에서는 AI 가 질문 · 프롬프트 인젝션에 따라 인스턴스 종료, 보안 그룹 개방,
  EKS/ECS/DynamoDB 삭제, **CloudTrail 중지**까지 기술적으로 가능하다. 다른 계정은 대상 역할이
  `ReadOnlyAccess` 라 읽기만 된다. IAM · RDS · ElastiCache · MSK · CloudFormation · S3 는 권한이 없다.
- 이 구조는 원본 v1(whchoi98/awsops main)에서 그대로 온 것이다 — 이 포크는 모델 이름과 태그만 바꿨다.

**원작자 v2 의 판단 (aws-samples/sample-awsops, 2026-11-27 dev 기준).** v2 는 `call_aws` 를 배포 목록에서
빼고 정적 도구(`core_helpers_mcp.py`)로 바꿨으며, 도구 Lambda 역할을 서비스별 Describe/List/Get + 리전
조건으로 좁혔다. 변경(리메디에이션) 기반은 사람 승인(4-eyes · 5분 만료 · kill-switch)까지 설계했지만
`remediation_enabled` 설명에 「2026-06-11 결정 번복 — DO NOT ENABLE. AWSops 는 읽기 전용으로 남고,
변경은 운영자의 SSM/Change Manager/IaC 몫」이라고 적고 영구히 꺼 두었다(`terraform/foundation/variables.tf`).
원작자도 결국 「AI 는 읽기 전용」으로 정리한 것이다. v2 에도 남은 약점: 대상 역할 `ReadOnlyAccess`,
Cognito MFA OFF, 도구 결과(로그 · 태그)를 신뢰 불가 데이터로 표시하지 않음.

## Decision / 결정

1. **실행 위치.** 대시보드 · Steampipe · Powerpipe 를 운영자의 맥에서 돌린다. Next.js 와 Steampipe 는
   `127.0.0.1` 에만 바인딩한다(`next start -H 127.0.0.1`, `--database-listen local`). ALB · Cognito ·
   nginx · code-server · AgentCore 게이트웨이는 쓰지 않는다. ALB 헤더가 없을 때 쓸 로컬 사용자를
   환경변수로 지정한다.
2. **자격증명.**
   - 목표: IAM Identity Center 단기 세션(`aws sso login`) + 계정마다 **보기 전용** 역할.
     기준 정책은 `ViewOnlyAccess`(메타데이터만)이고, 필요한 것만 좁게 더한다 — CloudWatch 지표,
     정해진 로그 그룹 읽기, Cost Explorer 읽기. `ReadOnlyAccess` 는 S3 객체 · DynamoDB 항목 ·
     Lambda 환경변수 · 로그 본문까지 읽으므로 쓰지 않는다.
   - 과도기(샌드박스): 장기 키는 읽기 전용 역할로 넘어가는 데에만 쓰고, 대시보드는 쓰기 권한이
     있는 자격증명을 직접 쓰지 않는다.
3. **수집 · 보관 · 경보는 AWS 안에.** 계정 간 CloudWatch 공유(OAM) · 조직 CloudTrail · CloudWatch
   알람은 모니터링 계정에 둔다. 맥은 그때그때 조회하는 창이다 — 맥이 꺼져도 감시는 멈추지 않는다.
4. **AI 는 읽기 전용.** AI 가 쓰는 데이터 경로는 Steampipe SELECT(`validateQuery`)뿐이다. AgentCore
   게이트웨이 도구(특히 `call_aws`)는 배포하지 않는다. 모델 공급자는 아직 정하지 않았다 — Bedrock 은
   쓰지 않을 예정이고, 샌드박스 계정은 Anthropic 모델 이용 약관이 막혀 있어(`NOT_AVAILABLE`) 지금은
   AI 를 끈 채로 쓴다. 공급자를 정할 때 이 읽기 전용 원칙은 그대로 둔다. 변경 작업을 AI 에 맡기려면 별도 ADR 로
   ① 읽기 동사 허용 목록 ② 사람 승인 ③ 그 작업만 가능한 단기 역할 ④ 로그 · 태그 등 외부 문자열을
   지시로 취급하지 않는 장치를 정한다.
5. **비용 데이터.** Cost Explorer(요청당 $0.01)는 캐시 워머 주기로 부르지 않고 하루 한 번 스냅샷
   (`src/lib/cost-snapshot.ts`)으로 받는다. 조직이 생기면 관리 계정에서 계정별로 한 번에 묻는다.
6. **단계적 이행: v1 로컬(과도기) → v2 로컬 모드.**
   - 지금은 이 저장소(v1)를 맥에서 돌린다(`scripts/mac/`).
   - 리소스 목록 · 모니터링 · 비용 · 보안/컴플라이언스 · 외부 연동 · 네트워크 다이어그램은 원작자 v2
     (`aws-samples/sample-awsops`, MIT-0) 웹을 **로컬 모드**로 돌려 쓴다. v2 의 화면 · API 는 그대로 두고,
     AWS 를 전제한 몇 지점만 환경변수로 켜는 얇은 로컬 층으로 바꾼다 — DB 연결(IAM 토큰 → 비밀번호),
     사용자 검증(Cognito → 로컬 사용자), 작업 넣기(SQS → 로컬 테이블), 비밀값(Secrets Manager → 로컬),
     그리고 로컬 Postgres · 로컬 인벤토리 동기화(v2 동기화 코드 재사용) · 로컬 작업 실행기(compliance ·
     finops_baseline · network_path)를 둔다.
   - 빼는 것: SG 규칙별 트래픽 근거(S3 Flow Logs + Athena 중계 Lambda), 진단 · 인사이트 · AgentCore 계열.
   - AI 는 공급자를 정한 뒤 v2 에 로컬 DB 를 SELECT 만 하는 조회 도구(v2 마이그레이션의 SELECT 전용 DB
     역할)를 붙이고, 그때 v1 을 정리한다.
   - 근거: v2 기능을 v1 에 옮겨 심으면 화면 약 25개 · API 약 50개를 다시 써야 해 3~6주, 로컬 모드는
     약 1.5~2.5주로 추정했다.

## Consequences / 결과

**얻는 것**
- 고정비 0(EC2 · ALB · NAT · 엔드포인트 · 공인 IP 없음).
- 인터넷에 열린 엔드포인트가 없다.
- AI 가 무엇도 바꿀 수 없다(원본보다 권한이 좁다).

**잃는 것**
- 여러 사람 접속 · 상시 운영 · 대시보드의 예약 진단과 알림.
- `steampipe-query` · `istio-mcp` 도구(VPC Lambda → EC2 Steampipe 구조라 맥에는 닿지 않음).
- 맥이 자는 동안의 데이터(수집은 AWS 쪽에서 하므로 조회 공백일 뿐이다).

**남는 위험과 대응**

| 위험 | 대응 |
|---|---|
| 노트북 분실 → 자격증명 노출 | 단기 SSO 세션 · 보기 전용 역할 · 디스크 암호화 |
| 같은 네트워크에서 대시보드 접근 · 사용자 헤더 위조 | `127.0.0.1` 바인딩 |
| 로그 · 태그를 통한 프롬프트 인젝션 | AI 읽기 전용(쓰기 도구 없음) |
| Cost Explorer 요금 누적 | 일 1회 스냅샷 |
| v1 은 원본에서 더 이상 관리되지 않음 | 맥 실행에 필요한 수정은 이 포크에서 유지, 장기적으로 v2 로컬 모드로 옮김 |
| v2 는 원본이 빠르게 바뀜 → 로컬 패치 충돌 | 로컬 층을 환경변수로 켜는 몇 파일에 모아 두고, 원본을 주기적으로 받아 맞춘다 |
| 과도기에 앱이 둘(v1 · v2) | 포트를 나눠(3000 · 3001) 같이 돌리고, AI 를 v2 로 옮기면 v1 을 끈다 |

**기업용으로 갈 때.** 같은 구조(보기 전용 역할 · AWS 쪽 수집 · AI 읽기 전용)를 클라우드에 올린다.
원본 v2(ECS Fargate + Aurora Serverless v2)의 목표 비용은 월 약 $175~180이다
(`docs/plans/2026-07-17-v1-to-v2-migration-review.md`).

## Alternatives Considered / 검토한 대안

- **EC2 v1 그대로**: 월 약 $380, 실측 사용량에 비해 과하다.
- **원본 v2**: 월 약 $175~180, 1인 학습 목적에는 여전히 비용이 크다.
- **EC2 를 SSM 포트포워딩으로만 접속(앞단 제거)**: ALB · Cognito 비용은 빠지지만 EC2 · 디스크 비용은 남는다.
- **v2 기능을 v1 에 옮겨 심기**: 원본 업데이트와 무관해지지만 화면 · API 를 다시 쓰고 이력용 저장소도
  새로 만들어야 해 품이 가장 크다(3~6주 추정).
- **v2 전체(AI · 진단 포함)를 로컬로**: v2 는 AI 의 실시간 Steampipe 경로를 일부러 꺼 두었고
  (`steampipeAvailable()` 고정 false) AgentCore 를 전제하므로 2~4주 이상 걸리고 원작자 판단을 거스른다.
