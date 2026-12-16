import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CaptionDisplay } from './CaptionDisplay';
import { AddPersonModal } from './AddPersonModal';
vi.mock('@/hooks/useVoiceInput', () => ({ useVoiceInput: () => ({ reset: vi.fn() }) }));
afterEach(cleanup);
it.each([[true, '🔍 Found'], [false, '🔍 Still searching'], [undefined, '🔍 Finder']] as const)('labels finder result %s correctly', (found, label) => {
  render(<CaptionDisplay text="Result" isVisible mode="finder" found={found} />);
  expect(screen.getByText(label)).toBeInTheDocument();
  if (found !== true) expect(screen.queryByText('🔍 Found')).not.toBeInTheDocument();
});
it('enrolls an existing person with a one-character name after consent', async () => {
  const save = vi.fn().mockResolvedValue(true);
  render(<AddPersonModal isOpen existingPerson initialName="李" initialRelation="Friend" onClose={vi.fn()} onSave={save} />);
  expect(screen.getByLabelText('Name')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Save Face' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('李', 'Friend'));
});
