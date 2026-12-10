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

export function bindPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/login/bind' : '/login/bind'
}

export function recoveryCodesPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/login/recovery-codes' : '/login/recovery-codes'
}

export function accountRecoveryPath(portal: Portal): string {
  return portal === 'admin' ? '/admin/account/recovery-codes' : '/account/recovery-codes'
}
