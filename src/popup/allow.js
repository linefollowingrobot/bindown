const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const done = () => {
  $('title').textContent = 'All set';
  $('text').textContent = 'Hover any picture or video and click the round button. If a tab that was already open shows no button, refresh it.';
  $('allow').hidden = true;
};
// permissions.request must be called straight from the click
$('allow').addEventListener('click', async () => {
  try {
    if (await api.permissions.request({ origins: ['<all_urls>'] })) done();
    else $('text').textContent = 'It is still switched off. Press the button again and choose Allow.';
  } catch (e) {
    $('text').textContent = `Could not ask the browser (${e.message || e}). Open about:addons, choose BinDown, then Permissions, and switch on access to all websites.`;
  }
});
api.permissions.contains({ origins: ['<all_urls>'] }).then((has) => has && done());
