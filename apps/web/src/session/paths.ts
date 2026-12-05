import type { Portal } from '@ne/contracts'

export function portalOf(path: string): Portal {
  return path === '/admin' || path.startsWith('/admin/') ? 'admin' : 'business'
}

export function loginPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/login' : '/login'
}

export function forcedPasswordPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/login/password' : '/login/password'
}

export function secondFactorPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/login/mfa' : '/login/mfa'
}

export function accountPasswordPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/account/password' : '/account/password'
}
