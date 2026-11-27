// 로컬 모드 (맥에서 1인 운영) — ADR-010
// Local mode (single operator on a Mac) — see docs/decisions/010-local-mac-single-operator.md
//
// AWSOPS_LOCAL_MODE=1  : ALB/Cognito 없이 127.0.0.1 에서만 돌린다는 표시.
//                        로컬 파일(~/.aws/config, ~/.steampipe/config, kubeconfig)이나
//                        AWS 를 바꾸는 API 는 막는다 — 설정은 scripts/mac/ 으로 한다.
// AWSOPS_LOCAL_USER    : ALB 헤더가 없을 때 쓸 사용자 이메일 (adminEmails 와 맞춘다).
import { NextResponse } from 'next/server';

export function isLocalMode(): boolean {
  return process.env.AWSOPS_LOCAL_MODE === '1';
}

export function getLocalUserEmail(): string | null {
  if (!isLocalMode()) return null;
  const email = (process.env.AWSOPS_LOCAL_USER || '').trim();
  return email || null;
}

// 로컬 모드에서 막는 기능이면 403 응답을, 아니면 null 을 돌려준다.
// Returns a 403 response when the feature is blocked in local mode, otherwise null.
export function blockInLocalMode(feature: string): NextResponse | null {
  if (!isLocalMode()) return null;
  return NextResponse.json(
    {
      error: `${feature} is disabled in local mode (read-only). Use scripts/mac/ to change local configuration.`,
      localMode: true,
    },
    { status: 403 },
  );
}
