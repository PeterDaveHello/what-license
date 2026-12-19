const header = 'SPDX-License-Identifier: MIT'
const exclusion = 'The MIT License does not apply to this file.'

const projectGrant =
  'SPDX-License-Identifier: ISC\n\n- This project is licensed under '
export const conflictingDeclarations = [
  ['linked', projectGrant + '[MIT](https://opensource.org/licenses/MIT).'],
  ['plain', projectGrant + 'MIT.'],
  ['reference', projectGrant + '[MIT][license].\n\n[license]: ./Apache-2.0'],
] as const

export const deniedUse =
  'Permission for commercial use of this software is hereby denied.'
export const exclusivePurpose = 'For non-commercial purposes only.'
export const deniedAnswer =
  header + '\nIs this project licensed under MIT? No, it is not.'
export const restrictedDeclarations = [
  ['denied purpose', header + '\n' + deniedUse],
  ['exclusive purpose under a label', 'License: MIT\n' + exclusivePurpose],
] as const

export const excludedDeclarations = [
  [
    'dated attribution',
    '// Copyright (c) 2026 Acme Inc.\n// ' + header + '\n// ' + exclusion,
  ],
  [
    'wrapped exclusion',
    '// ' + header + '\n// The MIT License does not apply\n// to this file.',
  ],
  [
    'spaced exclusion',
    '// ' + header + '\n// The MIT License does not apply  to this file.',
  ],
  ['parenthesized ID', 'SPDX-License-Identifier: (MIT)\n' + exclusion],
] as const
