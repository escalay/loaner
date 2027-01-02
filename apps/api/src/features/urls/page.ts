/** The page a locked URL shows: what it is, and where to type the password. In the artifacts theme's look. */
const safe = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

export const unlockPage = ({ title, next, note }: { title?: string; next: string; note?: string }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title ? `${safe(title)}, locked` : 'Locked'}</title>
<style>
@import url('https://api.fonts.coollabs.io/css2?family=Archivo:wght@400;600&family=Archivo+Narrow:wght@700&display=swap');
:root { color-scheme: light dark }
* { box-sizing: border-box }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: light-dark(#e1e8e3, #101713); color: light-dark(#14201a, #e8efe9); font: 16px/1.5 Archivo, 'Helvetica Neue', Arial, sans-serif }
main { width: min(100%, 400px); background: light-dark(#fff, #18221c) }
header { --tear: 6px; background: light-dark(#2f6b4a, #1d4530); color: #fff; padding: 28px 28px calc(24px + var(--tear)); -webkit-mask: radial-gradient(circle at 50% 100%, #0000 var(--tear), #000 calc(var(--tear) + .5px)) 50% 100% / calc(var(--tear) * 3) 100% repeat-x; mask: radial-gradient(circle at 50% 100%, #0000 var(--tear), #000 calc(var(--tear) + .5px)) 50% 100% / calc(var(--tear) * 3) 100% repeat-x }
h1 { margin: 0; font: 700 32px/1.08 'Archivo Narrow', Archivo, Arial, sans-serif; letter-spacing: -.01em; overflow-wrap: anywhere }
header p { margin: 8px 0 0; color: #dcebe2 }
form { display: grid; gap: 16px; padding: 20px 28px 28px }
label { display: grid; gap: 6px; font-weight: 600 }
input { width: 100%; min-height: 48px; padding: 10px 12px; border: 1px solid light-dark(#7c8a81, #6b7d72); border-radius: 6px; background: light-dark(#fff, #101713); color: inherit; font: 400 16px/1.4 inherit }
button { min-height: 48px; border: 0; border-radius: 6px; background: light-dark(#2f6b4a, #86cfa5); color: light-dark(#fff, #0d1a12); font: 600 16px/1.2 inherit; font-family: inherit; cursor: pointer }
:focus-visible { outline: 2px solid light-dark(#2f6b4a, #86cfa5); outline-offset: 2px }
[role=alert] { margin: 0; color: light-dark(#a93226, #f2938a) }
</style>
</head>
<body>
<main>
<header><h1>${title ? safe(title) : 'This page is locked'}</h1><p>It opens with a password.</p></header>
<form method="post" action="/_loaner/unlock">
<input type="hidden" name="next" value="${safe(next)}">
${note ? `<p role="alert">${safe(note)}</p>` : ''}
<label>Password<input name="password" type="password" autocomplete="current-password" required autofocus></label>
<button>Open</button>
</form>
</main>
</body>
</html>
`
