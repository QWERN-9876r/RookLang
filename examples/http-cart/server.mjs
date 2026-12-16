import { cartAPI } from './cart-api.rk'

export function fetch(request) {
  switch (new URL(request.url).pathname) {
    case '/api/cart':
      return cartAPI(request)

    case '/':
      return new Response(Bun.file(new URL('./index.html', import.meta.url)))

    case '/client.js':
      return new Response(Bun.file(new URL('./client.js', import.meta.url)))

    default:
      return new Response('Not found', { status: 404 })
  }
}

if (import.meta.main) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: Number(Bun.env.PORT ?? 3000), fetch })

  console.log(server.url.href)
}
