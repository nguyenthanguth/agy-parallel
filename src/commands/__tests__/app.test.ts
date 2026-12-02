import { describe, expect, it } from 'vitest';
import { browserCommand } from '../app.js';

describe('browserCommand()', () => {
  const url = 'http://127.0.0.1:52413/?t=003b087';

  it('opens the address through the URL protocol handler on Windows, not explorer.exe', () => {
    expect(browserCommand('win32', url)).toEqual(['rundll32.exe', ['url.dll,FileProtocolHandler', url]]);
  });

  it('uses open on macOS and xdg-open elsewhere', () => {
    expect(browserCommand('darwin', url)).toEqual(['open', [url]]);
    expect(browserCommand('linux', url)).toEqual(['xdg-open', [url]]);
  });
});
