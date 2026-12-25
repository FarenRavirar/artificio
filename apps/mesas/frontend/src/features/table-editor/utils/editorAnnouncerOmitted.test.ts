import { describe, it, expect } from 'vitest';
import { editorStateToPayload, mapApiToEditorState } from './editorMapping';
import { isFieldFilled, validateEditorField } from './editorValidation';
import { createDefaultEditorState } from '../hooks/useTableEditor';
import type { TableEditorState } from '../types';

// Spec 108 §7.5: a marca `gm_omitted` vem do banco e o editor nunca a liga.
// Com a marca salva, anunciante sem nome é válido e envia actual_gm_name null.

function makeAnnouncer(overrides: Partial<TableEditorState> = {}): TableEditorState {
  return { ...createDefaultEditorState(), publisherRole: 'announcer', ...overrides };
}

describe('editor — anunciante sem mestre (spec 108 §7.5)', () => {
  it('carrega a marca gm_omitted da mesa salva e não liga sozinha', () => {
    expect(mapApiToEditorState({ publisher_role: 'announcer', actual_gm_name: null, gm_omitted: true }).gmOmitted).toBe(true);
    expect(mapApiToEditorState({ publisher_role: 'announcer', actual_gm_name: null }).gmOmitted).toBe(false);
  });

  it('com a marca salva, nome vazio não é erro de validação', () => {
    const state = makeAnnouncer({ actualGmName: '', gmOmitted: true });
    expect(validateEditorField('actualGmName', state)).toBeNull();
    expect(isFieldFilled('actualGmName', state)).toBe(true);
  });

  it('sem a marca, anunciante sem nome continua barrado', () => {
    const state = makeAnnouncer({ actualGmName: '', gmOmitted: false });
    expect(validateEditorField('actualGmName', state)).toBe('Nome do mestre obrigatório quando você é apenas anunciante');
    expect(isFieldFilled('actualGmName', state)).toBe(false);
  });

  it('envia actual_gm_name null quando o nome está vazio (PUT decide pela marca salva)', () => {
    expect(editorStateToPayload(makeAnnouncer({ actualGmName: '', gmOmitted: true })).actual_gm_name).toBeNull();
    expect(editorStateToPayload(makeAnnouncer({ actualGmName: '   ', gmOmitted: true })).actual_gm_name).toBeNull();
    expect(editorStateToPayload(makeAnnouncer({ actualGmName: 'Mestre Real', gmOmitted: true })).actual_gm_name).toBe('Mestre Real');
  });
});
