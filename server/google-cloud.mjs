export async function googleRequest(url, options) {
  const { applicationDefault } = await import('firebase-admin/app')
  const { access_token } = await applicationDefault().getAccessToken()
  return fetch(url, { ...options, redirect: 'error', headers: { ...options?.headers, authorization: 'Bearer ' + access_token } })
}
