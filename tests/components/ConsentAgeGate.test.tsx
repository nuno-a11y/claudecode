import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { ConsentAgeGate } from '@/components/consent/ConsentAgeGate';
import ko from '../../messages/ko.json';

// ConsentAgeGate renders user-facing copy via next-intl (`consent` namespace),
// so it must be rendered under a NextIntlClientProvider even in tests — the
// component throws without an intl context. Real ko messages are used so this
// test also exercises the actual message catalog, not a test-only stand-in.
function renderGate(children: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="ko" messages={ko}>
      <ConsentAgeGate>{children}</ConsentAgeGate>
    </NextIntlClientProvider>,
  );
}

describe('ConsentAgeGate', () => {
  it('hides children until all three consents are checked, then reveals them', async () => {
    renderGate(<div data-testid="protected">업로드 영역</div>);
    expect(screen.queryByTestId('protected')).toBeNull();

    await userEvent.click(screen.getByTestId('consent-own-photo'));
    await userEvent.click(screen.getByTestId('consent-age'));
    // Still hidden — cross-border transfer consent not yet given.
    expect(screen.queryByTestId('protected')).toBeNull();

    await userEvent.click(screen.getByTestId('consent-transfer'));
    expect(screen.getByTestId('protected')).toBeInTheDocument();
  });
});
