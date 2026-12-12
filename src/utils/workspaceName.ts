const DEFAULT_WORKSPACE_NAME = 'Untitled'

async function fetchWithTimeout(url, options, timeout = 5000) {
  return Promise.race([
    fetch(url, options),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Request timed out')), timeout)
    )
  ])
}

export async function fetchRandomWorkspaceName(): Promise<string> {
  try {
    const response = await fetchWithTimeout(
      'https://random-word-api.herokuapp.com/word?number=2',
      undefined,
      3000
    )
    const words = await response.json()

    if (!response.ok || !Array.isArray(words) || words.length === 0) {
      throw new Error('Invalid random workspace name response')
    }

    return words
      .map(word => word[0].toUpperCase() + word.slice(1))
      .join('')
  } catch (error) {
    console.error('Failed to fetch random name:', error)
    return DEFAULT_WORKSPACE_NAME
  }
}
