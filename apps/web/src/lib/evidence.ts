// 证据上传请求构造（纯函数，可单测）：
// 文件名按线上契约 `x-original-name: encodeURIComponent(name)` 传输；
// 关联点位只在填写时携带。浏览器只走同源 /evidence。
import {
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  encodeOriginalName,
  ORG_ID_HEADER,
  ORIGINAL_NAME_HEADER,
  POINT_ID_HEADER,
  MARK_HEADER,
  SCOPE_ID_HEADER,
  SCOPE_KIND_HEADER,
  type SecurityMark,
} from '@ne/contracts'

export interface EvidenceUploadInput {
  readonly name: string
  readonly pointId: number | null
  readonly bytes: Uint8Array
  readonly scopeKind?: string
  readonly scopeId?: string
  readonly orgId?: string
  readonly mark?: SecurityMark
}

export interface EvidenceUploadRequest {
  readonly url: string
  readonly method: 'POST'
  readonly body: Uint8Array
  readonly headers: Record<string, string>
}

export function buildEvidenceUploadRequest(input: EvidenceUploadInput): EvidenceUploadRequest {
  const headers: Record<string, string> = {
    'content-type': EVIDENCE_CONTENT_TYPE,
    [ORIGINAL_NAME_HEADER]: encodeOriginalName(input.name),
  }
  if (input.pointId != null) headers[POINT_ID_HEADER] = String(input.pointId)
  if (input.scopeKind) headers[SCOPE_KIND_HEADER] = input.scopeKind
  if (input.scopeId) headers[SCOPE_ID_HEADER] = input.scopeId
  if (input.orgId) headers[ORG_ID_HEADER] = input.orgId
  if (input.mark) headers[MARK_HEADER] = JSON.stringify(input.mark)
  return {
    url: EVIDENCE_ROUTES.base,
    method: 'POST',
    body: input.bytes,
    headers,
  }
}