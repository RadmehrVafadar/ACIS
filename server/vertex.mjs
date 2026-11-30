import { fault } from './files.mjs'

function positiveInteger(env, name, fallback) {
  const value = Number(env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + ' must be a positive integer.')
  return value
}

export function createVertexCoach(env = process.env) {
  const { ACIS_VERTEX_PROJECT: project, ACIS_VERTEX_LOCATION: location, ACIS_VERTEX_MODEL: model } = env
  if (![project, location, model, env.ACIS_VERTEX_REQUESTS_PER_MINUTE, env.ACIS_VERTEX_MAX_OUTPUT_TOKENS].some(Boolean))
    return
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project || ''))
    throw new Error('Set ACIS_VERTEX_PROJECT to the Google Cloud project ID.')
  if (!/^[a-z][a-z0-9-]{0,49}[a-z0-9]$/.test(location || ''))
    throw new Error('Set ACIS_VERTEX_LOCATION to global or a Google Cloud region.')
  if (!/^gemini-[a-z0-9][a-z0-9.-]{0,92}$/.test(model || ''))
    throw new Error('Set ACIS_VERTEX_MODEL to a Gemini publisher model ID.')
  const limit = positiveInteger(env, 'ACIS_VERTEX_REQUESTS_PER_MINUTE', 10)
  const maxOutputTokens = positiveInteger(env, 'ACIS_VERTEX_MAX_OUTPUT_TOKENS', 1400)
  const host = location === 'global' ? 'aiplatform.googleapis.com' : location + '-aiplatform.googleapis.com'
  const url = `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`
  let requests = []

  async function generate(input, instruction, signal, reserveRequest) {
    signal.throwIfAborted()
    const now = Date.now()
    requests = requests.filter(time => time > now - 60000)
    if (requests.length >= limit) {
      const seconds = Math.ceil((requests[0] + 60000 - now) / 1000)
      throw fault(`The studio reached its Gemini request limit. Try again in ${seconds}s.`, 429)
    }
    reserveRequest?.()
    requests.push(now)

    const { applicationDefault } = await import('firebase-admin/app')
    const credential = await applicationDefault().getAccessToken().catch(() => {
      throw fault('Gemini could not authenticate with Google Cloud. Ask the studio operator to check the VM service account.', 503)
    })
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + credential.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{ role: 'user', parts: [{ text: input }] }],
        generationConfig: { maxOutputTokens },
        labels: { acis_feature: 'coach' },
      }),
    })
    if (response.status === 401 || response.status === 403)
      throw fault('Vertex AI denied access. Ask the studio operator to check the VM identity, the Vertex AI API, and aiplatform.endpoints.predict in the configured project.', 503)
    if (response.status === 429)
      throw fault('Vertex AI reached its quota or capacity. Try again later. If this continues, ask the studio operator to check the project quota.', 429)
    if (response.status === 404)
      throw fault('Vertex AI could not find the configured Gemini model. Ask the studio operator to check the model and location.', 502)
    if (!response.ok) throw fault('Vertex AI returned HTTP ' + response.status + '. Try again later.', 502)
    const result = await response.json()
    const answer = (result.candidates?.[0]?.content?.parts || [])
      .filter(part => !part.thought && typeof part.text === 'string')
      .map(part => part.text).join('').trim()
    if (!answer) throw fault('Gemini returned no coaching message. Try a shorter question.', 502)
    return answer
  }

  return { model, generate }
}
