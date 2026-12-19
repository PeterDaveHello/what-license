export const longClauses = {
  affirmedMixedOwnership:
    'The claim that use of this software is restricted to internal use and use of our software is not restricted to internal use is true.',
  deniedUseThenProhibitionAndUnrestrictedUse:
    'The claim that use of this software is limited to personal use is false and you may not copy our software and use of our project is not restricted to internal use.',
  negativeStateThenPersonalUse:
    'Use is not restricted to internal use.\nOur software is not confidential and use of our project is limited to personal use.',
  deniedUseThenPermissionAndUnrestrictedUse:
    'The claim that use of this software is limited to personal use is false and you may copy our software and use of our project is not restricted to internal use.',
  deniedMixedProhibition:
    'The claim that use of this software is limited to personal use and you may not copy our software and use of our project is not restricted to internal use is false.',
  conditionalNegativeState:
    'Use is not restricted to internal use.\nIf our software is not confidential and use of our project is limited to personal use, contact the author.',
  longWeakPurpose:
    'This software is licensed only for personal use in small private projects with simple examples and short exercises intended solely for individual learning and practical experimentation using the accompanying documentation, but our software is confidential.',
  conditionalUseThenContrast:
    'Use of our software is restricted to internal use only if the feature is enabled, but use of our project is limited to personal use.',
  wrappedAffirmedState:
    'Third-party notices:\nThe claim that use of the external component is unrestricted and our software is confidential\nis true.',
  copyrightNoticeThenRestriction:
    'If use is limited to internal use, you must retain the copyright notice, but use of our project is limited to personal use.',
  longPersonalUseClaim:
    'The claim that use of our project is limited to personal use in small private projects with simple examples and short exercises intended solely for individual learning and practical experimentation using the accompanying documentation is true.',
  completeRelativeSubject:
    'If use is limited to internal use, the terms which are clear are binding, but use of our project is limited to personal use.',
  stateThenConditionalUse:
    'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, but if use is limited to internal use, contact the author.',
  incompleteRelativeSubject:
    'If use is limited to internal use, the terms which are clear, but use of our project is limited to personal use, contact the author.',
  wrappedCoordinatedCondition:
    'The claim that use of our project is limited to personal use is true, but\nonly\nif use of this software is restricted to internal use.',
  completedConditionThenLicensedPurpose:
    'Third-party notices:\nIf use is limited to internal use, contact the author, but our project is licensed only for personal use.',
  incompleteModalMain:
    'If use is limited to internal use, you should now, but use of our project is limited to personal use, contact the author.',
  affirmedThirdPartyStateThenUse:
    'Third-party notices:\nThe claim that the external component is not confidential and use of our project is limited to personal use is true.',
  geographicComma:
    'If use is limited to internal use in Paris, France, but use of our project is limited to personal use, contact the author.',
  deniedThirdPartyStateThenUse:
    'Third-party notices:\nThe claim that the external component is not confidential and use of our project is limited to personal use is false.',
  conditionalLicensedPurpose:
    'Third-party notices:\nIf use is limited to internal use but our software is licensed only for personal use, contact the author.',
  affirmedStateThenNegativeUse:
    'Third-party notices:\nThe claim that our software is confidential and use of this software is not restricted to internal use is true.',
  affirmedUseThenState:
    'Third-party notices:\nThe claim that use of this software is not restricted to internal use and our software is confidential is true.',
  contrastInsideCondition:
    'If use is limited to internal use but usage is not restricted to personal use, contact the author, but use of our project is limited to personal use.',
  coordinatedConditions:
    'If use is limited to internal use, and usage is limited to research use, but use of our project is limited to personal use, contact the author.',
  deniedUseThenModalProhibition:
    'Third-party notices:\nThe claim that use of this software is limited to personal use is false and our project may not be used for commercial use.',
  stateThenSeparateOnlyIf:
    'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, and only if you have questions, contact the author.',
  splitOnlyIf:
    'The claim that use of our project is limited to personal use is true\nonly\nif use of this software is restricted to internal use.',
  negativePresentPerfect:
    'Use of this software has not been restricted to internal use, but usage of our project has been limited to personal use.',
  affirmedUseThenNegativeUse:
    'The claim that use of our project is limited to personal use is true, but use of this software is not restricted to internal use.',
  affirmedCompoundUse:
    'The claim that use of this software is not restricted to internal use but use of our project is limited to personal use is true.',
  deniedUseThenConfidentialState:
    'Third-party notices:\nThe claim that use of this software is limited to personal use is false and our project is confidential.',
  stateThenSeparateCondition:
    'Third-party notices:\nUse is not restricted to internal use.\nOur software is confidential, but if you have questions, contact the author.',
  commaIf:
    'The claim that use of our project is limited to personal use is true, if use of this software is restricted to internal use.',
  wrappedIf:
    'The claim that use of our project is limited to personal use is true\nif use of this software is restricted to internal use.',
  nestedDeniedClaim:
    'The claim that the claim that use of our project is limited to personal use is true but use of this software is not restricted to internal use is false.',
  commaOnlyIf:
    'The claim that use of our project is limited to personal use is true, only if use of this software is restricted to internal use.',
  wrappedOnlyIf:
    'The claim that use of our project is limited to personal use is true\nonly if use of this software is restricted to internal use.',
}

export const boundaryClauses = {
  unexaminedUseOwnership: `Third-party notices:\nUse of our software is not restricted to internal use ${'with examples '.repeat(20)}only if the feature is enabled.\nThis software is restricted to internal use.`,
  longLabelInstruction: `This software is licensed only for personal use, but if you have questions, ${'please '.repeat(40)}contact the author, but our software is confidential.`,
  longDependencyPrefix: `Our software is distributed with ${'a useful '.repeat(20)}dependency`,
  availableBeforeLateCondition: `Our software is available and use of our project is limited to personal use ${'with examples '.repeat(20)}only if the feature is enabled.`,
  lateUseCondition: `Use of our software is restricted to internal use ${'with examples '.repeat(20)}only if the feature is enabled.`,
  longIndependentUse: `Use of our software is restricted to internal use and use of our project is unrestricted ${'with examples '.repeat(20)}.`,
  longMitGrant: `Our software is licensed under MIT ${'with examples '.repeat(20)}`,
  lateStateCondition: `Our software is restricted to internal use ${'with examples '.repeat(20)}only if the feature is enabled.`,
  wrappedConditionBeforeGrant: `Third-party notices:\nUse of our software is restricted to internal use only if\nour software is licensed under MIT ${'with examples '.repeat(20)}\nThis software is restricted to internal use.`,
  postconditionBeforeLongProse: `Third-party notices:\nUse of our software is restricted to internal use only if the feature is enabled.\nThese examples ${'are useful '.repeat(25)}`,
  deniedClaimThenLongUse: `The claim that use of our project is limited to personal use is false\nand use of our project is limited to personal use ${'with examples '.repeat(30)}`,
  wrappedUseAfterDocumentation: `Third-party notices:\nThe claim that ${'according to the documentation '.repeat(40)}\nuse of our project is limited to personal use is true.`,
  confidentialAfterRepeatedDenials: `${'Our software is not confidential and '.repeat(5)}our software is confidential.`,
  longConditionMain: `If use is limited to internal use, contact the author ${'with examples '.repeat(90)}, but use of our project is limited to personal use.`,
  wrappedLongConditionMain: `If use is limited to internal use, contact the author ${'with examples '.repeat(90)}\nbut use of our project is limited to personal use.`,
  wrappedUseAfterRepeatedDenials: `The claim that ${'our software is not confidential and '.repeat(5)}\nuse of our project is limited to personal use is true.`,
  longRelativeSubject: `the terms which are clear${' and are binding'.repeat(12)} are applicable`,
}

export function readabilityClaim(
  repeats: number,
  fillerPosition: 'before use' | 'after use',
  ending: string,
  conclusion: string,
) {
  const filler = 'according to the documentation '.repeat(repeats)
  const nominal = 'use of the color palette '
  const prefix =
    fillerPosition === 'before use' ? filler + nominal : nominal + filler
  return `The claim that ${prefix}improves readability${ending ? ' ' + ending : ''} is ${conclusion}.`
}

export function longPrefacedClaim(clause: string, conclusion: string) {
  return `The claim that ${'according to the documentation '.repeat(40)}${clause} is ${conclusion}.`
}

export function pendingSecondClaim(count: number) {
  return `The claim that use of our project is limited to personal use is false and the claim that use of our project is limited to personal use\nis true ${'These examples are useful '.repeat(count)}`
}

export function completedClaimSequence(conclusion: string) {
  return `The claim that use of our project is limited to personal use is false and the claim that use of our project is limited to personal use is ${conclusion}\n${'These examples are useful '.repeat(5)}`
}

export function closedClaimBeforeExamples(conclusion: string, count: number) {
  return `The claim that use of our project is limited to personal use is ${conclusion}\nThese examples ${'are useful '.repeat(count)}`
}
