'use client'
import { authClient, authResult } from './auth-client'

type Challenge = { challenge: string; state: string }
type LoginResult = { success?: boolean; twoFactorRedirect?: boolean; twoFactorMethods?: string[] }

async function post<T>(path: string, body: object, headers?: HeadersInit): Promise<T> {
  return authResult(await authClient.$fetch<T>(path, { method: 'POST', body, headers }))
}

async function cryptography() {
  const opaque = await import('@serenity-kit/opaque')
  await opaque.ready
  return opaque.client
}

function checkPassword(value: string) {
  if (value.length < 12 || value.length > 128) throw new Error('请输入 12–128 个字符的密码')
}

// Passwords and client protocol states stay in memory on the client.
export async function signInOpaque(email: string, password: string, headers?: HeadersInit) {
  if (!password || password.length > 128) throw new Error('请输入有效密码后重试')
  const client = await cryptography()
  const { clientLoginState, startLoginRequest } = client.startLogin({ password })
  const challenge = await post<Challenge>(
    '/sign-in/opaque/challenge',
    {
      email: email.trim().toLowerCase(),
      loginRequest: startLoginRequest,
    },
    headers,
  )
  const result = client.finishLogin({
    password,
    clientLoginState,
    loginResponse: challenge.challenge,
  })
  if (!result) throw new Error('邮箱或密码不正确，请核对后重试，或点击“忘记密码？”重置')
  return post<LoginResult>('/sign-in/opaque/complete', {
    email: email.trim().toLowerCase(),
    loginResult: result.finishLoginRequest,
    encryptedServerState: challenge.state,
  })
}

async function registerOpaque(password: string, operation: 'enroll' | 'resetPassword') {
  checkPassword(password)
  const client = await cryptography()
  const { clientRegistrationState, registrationRequest } = client.startRegistration({ password })
  const { challenge, state } = await post<Challenge>(`/opaque/${operation}/challenge`, {
    registrationRequest,
  })
  const { registrationRecord } = client.finishRegistration({
    password,
    clientRegistrationState,
    registrationResponse: challenge,
  })
  return post(`/opaque/${operation}/complete`, { registrationRecord, state })
}

export async function enrollOpaque(password: string) {
  return registerOpaque(password, 'enroll')
}

export async function resetOpaquePassword(password: string) {
  return registerOpaque(password, 'resetPassword')
}

export async function changeOpaquePassword(currentPassword: string, newPassword: string) {
  checkPassword(newPassword)
  const client = await cryptography()
  const { clientLoginState, startLoginRequest } = client.startLogin({ password: currentPassword })
  const { clientRegistrationState, registrationRequest } = client.startRegistration({
    password: newPassword,
  })
  const challenge = await post<{
    loginChallenge: string
    registrationChallenge: string
    state: string
  }>('/opaque/changePassword/challenge', { loginRequest: startLoginRequest, registrationRequest })
  const result = client.finishLogin({
    password: currentPassword,
    clientLoginState,
    loginResponse: challenge.loginChallenge,
  })
  if (!result) throw new Error('当前密码不正确，请核对后重试，或点击“重置密码”')
  const { registrationRecord } = client.finishRegistration({
    password: newPassword,
    clientRegistrationState,
    registrationResponse: challenge.registrationChallenge,
  })
  return post('/opaque/changePassword/complete', {
    loginResult: result.finishLoginRequest,
    registrationRecord,
    encryptedServerState: challenge.state,
  })
}
