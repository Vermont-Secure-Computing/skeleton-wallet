import { h, mount } from './dom';
import { renderHome } from './views/home';
import { renderConnect } from './views/connect';
import { renderSign } from './views/sign';

async function route() {
  const [, kind, id] = location.hash.match(/^#\/(connect|sign)\/(.+)$/) ?? [];
  try {
    if (kind === 'connect' && id) await renderConnect(decodeURIComponent(id));
    else if (kind === 'sign' && id) await renderSign(decodeURIComponent(id));
    else await renderHome();
  } catch (err) {
    mount(h('h1', {}, 'Skeleton Wallet'), h('div', { class: 'note err' }, String((err as Error).message ?? err)));
  }
}

window.addEventListener('hashchange', route);
void route();
