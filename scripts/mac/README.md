# AWSops 맥 로컬 실행 / Running AWSops on a Mac

> **대체됨 (2026-11-28).** 이 맥의 대시보드는 v2 로컬 모드로 옮겼다 — 브랜치 `SeongWooJo/awsops-v2-local`의
> `docs/local-mode.md` · `scripts/v2/local/start-all.sh` (같은 `http://127.0.0.1:3000`). 이 v1 스크립트는
> 기록과 되돌리기용으로 남겨 둔다. 다시 띄우려면 먼저 v2 를 끈다(같은 3000 포트).
> Superseded by the v2 local mode on branch `SeongWooJo/awsops-v2-local`; kept for reference/rollback.

1인 운영자가 맥에서 대시보드를 띄워 여러 AWS 계정을 **읽기 전용**으로 보는 방법이다.
배경과 트레이드오프는 [ADR-010](../../docs/decisions/010-local-mac-single-operator.md).

- 대시보드 `http://127.0.0.1:3000`, Steampipe `127.0.0.1:9193` — 둘 다 이 맥에서만 열린다.
- ALB · Cognito · nginx · code-server · AgentCore 게이트웨이는 쓰지 않는다.
- 로컬 모드(`AWSOPS_LOCAL_MODE=1`)에서는 로컬 설정 파일이나 AWS 를 바꾸는 화면 기능
  (계정 추가/삭제, EKS 등록, EKS Access Entry 생성)이 막힌다 — 설정은 이 폴더의 스크립트로 한다.

## 0. 읽기 전용 역할 (계정마다 한 번)

대시보드는 쓰기 권한이 있는 자격증명을 직접 쓰지 않는다. 계정에 보기 전용 역할을 만들고,
맥의 자격증명은 그 역할로 넘어가는 데에만 쓴다.

```bash
aws cloudformation deploy --stack-name awsops-local-viewer \
  --template-file scripts/mac/awsops-local-viewer-role.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides TrustedPrincipalArn=<맥에서 쓰는 IAM 사용자/SSO 역할 ARN>
```

역할 권한: `ViewOnlyAccess` + `SecurityAudit`(메타데이터 · 설정만) + CloudWatch 지표 · CloudTrail
이벤트 조회 · Cost Explorer 조회 · Bedrock 모델 호출. S3 객체 · DynamoDB 항목 · 로그 본문 읽기와
모든 쓰기는 없다. 지우려면 `aws cloudformation delete-stack --stack-name awsops-local-viewer`.

`~/.aws/config` 에 프로필을 더한다:

```ini
[profile awsops-local]
role_arn = arn:aws:iam::<계정ID>:role/AWSopsLocalViewerRole
source_profile = default
role_session_name = awsops-local
region = ap-northeast-2
```

## 1. 설치 (한 번)

```bash
bash scripts/mac/setup.sh     # steampipe · powerpipe · aws 플러그인 · aws.spc · data/config.json
npm run build
```

## 2. 시작 · 중지

```bash
bash scripts/mac/start.sh     # http://127.0.0.1:3000
bash scripts/mac/stop.sh
```

로그: `~/Library/Logs/awsops/dashboard.log`

## 3. 다른 기기에서 보기 (Tailscale, 선택)

```bash
bash scripts/mac/tailscale.sh on      # http://<맥 이름>:3000 — tailnet 안에서만 열린다
bash scripts/mac/tailscale.sh off
```

- `tailscale serve`(tailnet 전용 중계)만 쓴다. `funnel`(인터넷 공개)은 쓰지 않는다.
- 앱은 그대로 127.0.0.1 에 묶여 있고, 이 포트의 serve 항목만 더하고 뺀다(다른 serve 항목은 그대로).
- 맥 이름으로 연다. `100.x` IP 로 열면 serve 항목과 이름이 맞지 않아 404 가 난다.
- tailnet 에서 이 맥에 닿는 사람은 모두 `AWSOPS_LOCAL_USER` 로 보인다 — tailnet(또는 ACL)을 내 기기로만 둘 것.
- serve 설정은 Tailscale 이 기억한다. 대시보드가 꺼져 있으면 502 가 난다.

## 설정값 (환경변수, `scripts/mac/env.sh`)

| 변수 | 기본값 | 뜻 |
|---|---|---|
| `AWSOPS_AWS_PROFILE` | `awsops-local` | 읽기 전용 역할 프로필 |
| `AWS_REGION` | `ap-northeast-2` | 조회 리전 |
| `AWSOPS_LOCAL_USER` | `local-admin` | ALB 헤더 대신 쓸 사용자 (`adminEmails` 를 쓰면 여기에 넣은 값과 맞출 것) |
| `AWSOPS_PORT` | `3000` | 대시보드 포트 |

## 알아 둘 것

- 맥이 잠들면 조회도 멈춘다. 24시간 감시 · 알림은 AWS 쪽(CloudWatch 알람 → 모니터링 계정)에서 한다.
- `kubernetes` · `trivy` 플러그인은 기본으로 넣지 않는다. 접속되지 않는 kubeconfig 를 가리키면
  캐시 워머의 k8s 쿼리가 매번 시간 초과로 멈출 수 있다.
- PDF 내보내기는 리눅스 Chromium 경로를 찾으므로 아직 동작하지 않는다(DOCX · MD · PPTX 는 된다).
- AI 는 읽기 전용(ADR-010). 모델 공급자는 미정이고, 샌드박스 계정은 Bedrock Anthropic 모델이
  막혀 있어 지금은 AI 화면이 동작하지 않는다.
