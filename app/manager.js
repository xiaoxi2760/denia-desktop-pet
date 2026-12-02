'use strict';
const roles = document.querySelector('#roles');
const message = document.querySelector('#message');
const pending = new Set();
const labels = { off: '未检测到实例', running: '运行中', hidden: '已隐藏', loading: '模型加载中',
  options: '启动器已打开', error: '模型加载失败', unknown: '状态暂不可用' };
async function refresh() {
  const pets = await window.manager.list();
  let live = 0;
  for (const pet of pets) {
    let card = document.getElementById('pet-' + pet.id);
    if (!card) {
      card = document.querySelector('#card').content.firstElementChild.cloneNode(true);
      card.id = 'pet-' + pet.id;
      card.dataset.id = pet.id;
      card.querySelector('h2').textContent = pet.name;
      roles.append(card);
    }
    const image = card.querySelector('img');
    const src = './portraits/' + encodeURIComponent(pet.portrait) + '.webp';
    if (image.getAttribute('src') !== src) image.src = src;
    const model = ['running','hidden'].includes(pet.state);
    if (model) live++;
    const status = card.querySelector('.state');
    status.textContent = labels[pet.state] || labels.unknown;
    status.classList.toggle('live', model);
    const start = card.querySelector('[data-action=start]');
    start.textContent = pet.state === 'hidden' ? '显示' : pet.state === 'error' ? '已启动' : '启动';
    for (const button of card.querySelectorAll('button')) {
      const action = button.dataset.action;
      button.disabled = pending.has(pet.id) || (action === 'quit' && pet.state === 'off')
        || (action === 'start' && ['running','loading','error'].includes(pet.state));
    }
  }
  document.querySelector('#count').textContent = live + ' 只运行中';
}
roles.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const card = button.closest('article');
  const id = card.dataset.id;
  pending.add(id);
  for (const b of card.querySelectorAll('button')) b.disabled = true;
  message.textContent = '';
  try {
    if (!await window.manager.action(id, button.dataset.action)) {
      message.textContent = card.querySelector('h2').textContent + '尚未确认操作。旧版桌宠需退出后从这里重新启动。';
    }
  } catch { message.textContent = '操作失败，请检查角色启动器。'; }
  finally { pending.delete(id); await refresh(); }
});
async function poll() {
  try { await refresh(); } catch { message.textContent = '暂时无法读取桌宠状态。'; }
  setTimeout(poll, 1200);
}
poll();
