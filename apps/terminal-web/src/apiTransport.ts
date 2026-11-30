// How the web app reaches the API from the browser (and in the server render of client components,
// which reads nothing): plain fetch, so the API counts the reader's own address. Server components
// get ./apiTransport.server.ts instead, through the `react-server` condition of `#apiTransport` in
// package.json (#269).
export function apiFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}
