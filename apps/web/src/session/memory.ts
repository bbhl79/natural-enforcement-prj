// 访问令牌只活在这一页的内存里。不写 localStorage、sessionStorage、Cookie 或地址栏。
let current: string | null = null

export function accessToken(): string | null {
  return current
}

export function rememberAccessToken(token: string): void {
  current = token
}

export function forgetAccessToken(): void {
  current = null
}
