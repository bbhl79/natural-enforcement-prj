// 来源校验。全部 POST /auth/ 写操作按路径前缀覆盖，不和 api 的监听地址比。
import { ForbiddenException, Inject, Injectable, type NestMiddleware } from '@nestjs/common'

export const ALLOWED_ORIGINS = Symbol('ALLOWED_ORIGINS')

/** 部署配置的对外合法源。空串与未设置都是空集合。 */
export function allowedOriginsFrom(raw: string | undefined): ReadonlySet<string> {
  if (!raw) return new Set()
  const found = new Set<string>()
  for (const part of raw.split(',')) {
    const origin = part.trim()
    if (origin) found.add(origin)
  }
  return found
}

interface OriginRequest {
  method?: string
  path?: string
  originalUrl?: string
  headers: { origin?: string | string[]; 'sec-fetch-site'?: string | string[] }
}

function pathname(req: OriginRequest): string {
  const raw = req.path ?? req.originalUrl ?? ''
  const query = raw.indexOf('?')
  return query === -1 ? raw : raw.slice(0, query)
}

function headerOf(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined
  return Array.isArray(value) ? value.join(',') : value
}

function authWrite(method: string | undefined, path: string): boolean {
  return method === 'POST' && path.startsWith('/auth/')
}

@Injectable()
export class OriginCheckMiddleware implements NestMiddleware {
  constructor(@Inject(ALLOWED_ORIGINS) private readonly allowed: ReadonlySet<string>) {}

  use(req: OriginRequest, _res: unknown, next: () => void): void {
    if (authWrite(req.method, pathname(req))) {
      const origin = headerOf(req.headers.origin)
      const site = headerOf(req.headers['sec-fetch-site'])
      if ((origin !== undefined && !this.allowed.has(origin)) || (site !== undefined && site !== 'same-origin')) {
        throw new ForbiddenException('来源不被接受')
      }
    }
    next()
  }
}
