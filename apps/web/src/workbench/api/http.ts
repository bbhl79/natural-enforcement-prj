// 工作台演示 API 处理共用的 HTTP 边界辅助（#203）：
// 统一 JSON / 错误信封 / zod 校验错误 / 请求体解析 / 路径解码与 UUID 生成。
import type { z } from 'zod'
import { WORKBENCH_ERROR_CODES, type DemoActor } from '@ne/contracts'

export interface WorkbenchApiContext {
  readonly url: URL
  readonly method: string
  readonly actor: DemoActor
  readonly storage: Storage
  readonly now: string
  readonly input: RequestInfo | URL
  readonly init?: RequestInit
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorLabel(status: number): string {
  switch (status) {
    case 400:
      return 'Bad Request'
    case 403:
      return 'Forbidden'
    case 404:
      return 'Not Found'
    case 409:
      return 'Conflict'
    default:
      return 'Error'
  }
}

export function workbenchError(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return jsonResponse(
    {
      statusCode: status,
      error: errorLabel(status),
      message,
      code,
      ...extra,
    },
    status,
  )
}

export function notFoundResponse(): Response {
  return workbenchError(404, WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN, '无权访问或记录不存在')
}

export function forbiddenResponse(): Response {
  return workbenchError(403, WORKBENCH_ERROR_CODES.FORBIDDEN, '当前账号无权执行该操作')
}

export function stateConflictResponse(
  state: { readonly revision: number; readonly status: string },
  message = '记录状态已变更，请刷新后重试',
): Response {
  return workbenchError(409, WORKBENCH_ERROR_CODES.STATE_CONFLICT, message, {
    revision: state.revision,
    status: state.status,
  })
}

export function validationErrorResponse(
  issues: readonly { path: string; code: string; message: string }[],
): Response {
  return jsonResponse(
    {
      statusCode: 400,
      error: 'Bad Request',
      message: '请求参数校验失败',
      issues: [...issues],
    },
    400,
  )
}

export function zodValidationResponse(error: z.ZodError): Response {
  return validationErrorResponse(
    error.issues.map((issue) => ({
      path: issue.path.join('.') || '(root)',
      code: issue.code,
      message: issue.message,
    })),
  )
}

export function invalidJsonResponse(): Response {
  return validationErrorResponse([
    { path: '(body)', code: 'custom', message: '请求体不是合法 JSON 对象' },
  ])
}

export async function readJsonBody(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  let raw: string | null = null
  if (init?.body !== undefined && init.body !== null) {
    if (typeof init.body === 'string') raw = init.body
    else if (init.body instanceof URLSearchParams) raw = init.body.toString()
    else {
      try {
        raw = await new Response(init.body).text()
      } catch {
        return { ok: false }
      }
    }
  } else if (typeof Request !== 'undefined' && input instanceof Request) {
    try {
      raw = await input.clone().text()
    } catch {
      return { ok: false }
    }
  }
  if (raw === null || raw.trim() === '') return { ok: false }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch {
    return { ok: false }
  }
}

export function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

export function generateUuid(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  const hex = (length: number) =>
    Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`
}
