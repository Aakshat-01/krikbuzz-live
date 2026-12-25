export function getStoredToken() {
  try {
    return localStorage.getItem('krikbuzz_token') || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token) {
  try {
    if (token) localStorage.setItem('krikbuzz_token', token);
    else localStorage.removeItem('krikbuzz_token');
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const activeToken = token !== undefined ? token : getStoredToken();
  if (activeToken) headers.Authorization = `Bearer ${activeToken}`;

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code || null;
    throw err;
  }

  return data;
}
