// background.ts registers its listener on import; we test by triggering it directly.

const EXPECTED_HOST = 'uk.co.acs_solutions.onedrive_local_opener';

describe('background service worker', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.isolateModules(() => {
      require('../src/background');
    });
  });

  function getLastListener() {
    const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1][0] as (
      msg: { action: string; url: string },
      sender: object,
      sendResponse: (r: { opened: boolean }) => void,
    ) => boolean | void;
  }

  it('calls sendNativeMessage with the url from the message', () => {
    (chrome.runtime.sendNativeMessage as jest.Mock).mockImplementation((_host, _msg, cb) =>
      cb({ opened: true }),
    );

    const sendResponse = jest.fn();
    getLastListener()({ action: 'openLocal', url: 'https://example.sharepoint.com/file.msg' }, {}, sendResponse);

    expect(chrome.runtime.sendNativeMessage).toHaveBeenCalledWith(
      EXPECTED_HOST,
      { url: 'https://example.sharepoint.com/file.msg' },
      expect.any(Function),
    );
    expect(sendResponse).toHaveBeenCalledWith({ opened: true });
  });

  it('responds opened:false when native host returns opened:false', () => {
    (chrome.runtime.sendNativeMessage as jest.Mock).mockImplementation((_host, _msg, cb) =>
      cb({ opened: false }),
    );

    const sendResponse = jest.fn();
    getLastListener()({ action: 'openLocal', url: 'https://example.sharepoint.com/unsynced.msg' }, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledWith({ opened: false });
  });

  it('responds opened:false when native host errors', () => {
    (chrome.runtime.sendNativeMessage as jest.Mock).mockImplementation((_host, _msg, cb) => {
      Object.defineProperty(chrome.runtime, 'lastError', {
        value: { message: 'Host not found' },
        configurable: true,
      });
      cb(undefined);
      Object.defineProperty(chrome.runtime, 'lastError', { value: undefined, configurable: true });
    });

    const sendResponse = jest.fn();
    getLastListener()({ action: 'openLocal', url: 'https://example.sharepoint.com/file.msg' }, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledWith({ opened: false });
  });

  it('ignores messages with unknown action', () => {
    const sendResponse = jest.fn();
    getLastListener()({ action: 'somethingElse', url: 'https://example.sharepoint.com/file.msg' }, {}, sendResponse);

    expect(chrome.runtime.sendNativeMessage).not.toHaveBeenCalled();
    expect(sendResponse).not.toHaveBeenCalled();
  });
});

describe('background download fallback', () => {
  type DownloadListener = (item: { id: number; url: string }) => Promise<void>;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.isolateModules(() => {
      require('../src/background');
    });
  });

  function getDownloadListener(): DownloadListener {
    const calls = (chrome.downloads.onCreated.addListener as jest.Mock).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1][0] as DownloadListener;
  }

  function nativeHostReplies(response: { opened: boolean } | undefined, lastError?: { message: string }) {
    (chrome.runtime.sendNativeMessage as jest.Mock).mockImplementation((_host, _msg, cb) => {
      if (lastError) Object.defineProperty(chrome.runtime, 'lastError', { value: lastError, configurable: true });
      cb(response);
      Object.defineProperty(chrome.runtime, 'lastError', { value: undefined, configurable: true });
    });
  }

  it('cancels and erases a SharePoint download the native host opened', async () => {
    nativeHostReplies({ opened: true });
    (chrome.downloads.cancel as jest.Mock).mockImplementation((_id, cb) => cb());

    await getDownloadListener()({ id: 7, url: 'https://example.sharepoint.com/sites/x/file.docx' });

    expect(chrome.runtime.sendNativeMessage).toHaveBeenCalledWith(
      EXPECTED_HOST,
      { url: 'https://example.sharepoint.com/sites/x/file.docx' },
      expect.any(Function),
    );
    expect(chrome.downloads.cancel).toHaveBeenCalledWith(7, expect.any(Function));
    expect(chrome.downloads.erase).toHaveBeenCalledWith({ id: 7 });
  });

  it('lets the download continue when the native host did not open it', async () => {
    nativeHostReplies({ opened: false });

    await getDownloadListener()({ id: 7, url: 'https://example.sharepoint.com/sites/x/unsynced.docx' });

    expect(chrome.runtime.sendNativeMessage).toHaveBeenCalled();
    expect(chrome.downloads.cancel).not.toHaveBeenCalled();
  });

  it('lets the download continue when the native host errors', async () => {
    nativeHostReplies(undefined, { message: 'Host not found' });

    await getDownloadListener()({ id: 7, url: 'https://example.sharepoint.com/sites/x/file.docx' });

    expect(chrome.downloads.cancel).not.toHaveBeenCalled();
  });

  it.each([
    ['a bypassed download', 'https://example.sharepoint.com/sites/x/file.docx?_odlo_bypass=1'],
    ['a non-SharePoint download', 'https://example.com/file.docx'],
    ['an unparseable URL', 'not a url'],
  ])('ignores %s', async (_label, url) => {
    await getDownloadListener()({ id: 7, url });

    expect(chrome.runtime.sendNativeMessage).not.toHaveBeenCalled();
    expect(chrome.downloads.cancel).not.toHaveBeenCalled();
  });
});
