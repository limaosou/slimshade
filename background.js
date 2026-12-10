chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'slimshade-compress-image',
    title: '用 SlimShade 瘦影压缩此图片',
    contexts: ['image']
  });
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'slimshade-compress-image' && info.srcUrl) {
    const targetUrl = chrome.runtime.getURL('workbench.html') + '?src=' + encodeURIComponent(info.srcUrl);
    chrome.tabs.create({ url: targetUrl });
  }
});
