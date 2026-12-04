(() => {
  const $ = id => document.getElementById(id);
  const s = window.pet;
  const VFIELDS = ['sapiVoice','sovitsUrl','sovitsRef','sovitsPrompt','sovitsPromptLang','sovitsLang','sovitsGptWeights','sovitsSovitsWeights','fishUrl','fishKey','fishRefId','fishModel','oaiUrl','oaiKey','oaiModel','oaiVoice','volcanoUrl','volcanoAppId','volcanoToken','volcanoCluster','volcanoVoiceId','minimaxUrl','minimaxKey','minimaxVoiceId','minimaxModel','volcano3Url','volcano3ApiKey','volcano3AppId','volcano3AccessKey','volcano3Resource','volcano3Speaker'];
  function showEngine(eng) {
    $('gSapi').hidden = eng !== 'sapi';
    $('gSovits').hidden = eng !== 'sovits';
    $('gFish').hidden = eng !== 'fish';
    $('gOpenai').hidden = eng !== 'openai';
    $('gVolcano').hidden = eng !== 'volcano';
    $('gMinimax').hidden = eng !== 'minimax';
    $('gVolcano3').hidden = eng !== 'volcano3';
  }
  $('vEngine').onchange = () => showEngine($('vEngine').value);
  async function load() {
    try {
      const c = await s.standaloneGet();
      $('aiFields').disabled = false;
      $('baseUrl').value = c.baseUrl || '';
      $('apiKey').value = c.apiKey || '';
      $('model').value = c.model || '';
      $('persona').value = c.persona || '';
      $('historyLimit').value = c.historyLimit || 40;
      $('maxTokens').value = c.maxTokens || 2048;
      $('temperature').value = (c.temperature === null || c.temperature === undefined) ? '' : c.temperature;
      $('topP').value = (c.topP === null || c.topP === undefined) ? '' : c.topP;
      $('timeoutSec').value = c.timeoutSec || 120;
      const v = c.voice || {};
      $('vEngine').value = v.engine || 'sapi';
      for (const f of VFIELDS) if (v[f] !== undefined && v[f] !== null) $(f).value = v[f];
      if (v.sovitsSpeed) $('sovitsSpeed').value = v.sovitsSpeed;
      if (v.volcanoSpeed) $('volcanoSpeed').value = v.volcanoSpeed;
      if (v.minimaxSpeed) $('minimaxSpeed').value = v.minimaxSpeed;
      if (v.volcano3SpeechRate !== undefined && v.volcano3SpeechRate !== null) $('volcano3SpeechRate').value = v.volcano3SpeechRate;
      showEngine($('vEngine').value);
    } catch (e) {
      $('aiStatus').textContent = '读取设置失败：' + e;
    }
  }
  async function save() {
    const voice = { engine: $('vEngine').value, sovitsSpeed: Number($('sovitsSpeed').value) || 1, volcanoSpeed: Number($('volcanoSpeed').value) || 1, minimaxSpeed: Number($('minimaxSpeed').value) || 1, volcano3SpeechRate: Number($('volcano3SpeechRate').value) || 0 };
    for (const f of VFIELDS) voice[f] = $(f).value;
    return await s.standaloneSave({
      baseUrl: $('baseUrl').value,
      apiKey: $('apiKey').value,
      model: $('model').value,
      persona: $('persona').value,
      ttsVoice: $('sapiVoice').value,
      voice,
      historyLimit: Number($('historyLimit').value),
      maxTokens: Number($('maxTokens').value),
      temperature: $('temperature').value === '' ? null : Number($('temperature').value),
      topP: $('topP').value === '' ? null : Number($('topP').value),
      timeoutSec: Number($('timeoutSec').value) || 120,
    });
  }
  let dirty = false;
  $('aiFields').addEventListener('input', () => { dirty = true; });
  async function saveChanges() {
    if (!dirty) return;
    const result = await save();
    if (!result?.ok) throw new Error(result?.error || '设置未保存');
    dirty = false;
  }
  let preview;
  async function test(kind) {
    try {
      await saveChanges();
      $('aiStatus').textContent = kind === 'voice' ? '正在合成语音…' : '正在测试对话…';
      if (kind === 'voice') {
        const result = await s.voice('你好，这是语音试听。');
        if (!result.ok) throw new Error(result.error);
        preview?.pause();
        preview = new Audio(result.url);
        try {
          const value = localStorage.getItem('denia.playbackVolume');
          if (value !== null) preview.volume = Math.max(0, Math.min(1, Number(value) / 100));
        } catch { /* 使用默认音量 */ }
        await preview.play();
        $('aiStatus').textContent = '正在试听';
        preview.onended = () => { $('aiStatus').textContent = '试听结束'; };
      } else {
        const result = await s.say('只回复两个字：可用');
        if (!result.ok) throw new Error(result.error);
        $('aiStatus').textContent = '她说：' + result.reply;
      }
    } catch (error) { $('aiStatus').textContent = '测试失败：' + error.message; }
  }
  $('testChat').onclick = () => test('chat');
  $('testVoice').onclick = () => test('voice');
  $('standaloneBox').addEventListener('toggle', () => {
    if ($('standaloneBox').open && $('aiFields').disabled) void load();
  });
  window.standalonePanel = { saveChanges };
})();
