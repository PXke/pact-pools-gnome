// Lint rules for the extension and its tools, close to GNOME Shell's own JavaScript style.

import js from '@eslint/js';
import globals from 'globals';

export default [
    js.configs.recommended,
    {
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            // Globals GJS provides to an extension.
            globals: {
                console: 'readonly',
                TextDecoder: 'readonly',
                TextEncoder: 'readonly',
            },
        },
        rules: {
            'array-bracket-spacing': ['error', 'never'],
            'arrow-parens': ['error', 'as-needed'],
            'comma-dangle': ['error', {
                arrays: 'always-multiline',
                objects: 'always-multiline',
                imports: 'always-multiline',
                exports: 'always-multiline',
                functions: 'never',
            }],
            curly: ['error', 'multi-or-nest', 'consistent'],
            'eol-last': 'error',
            eqeqeq: 'error',
            indent: ['error', 4, {SwitchCase: 0, ignoredNodes: ['ConditionalExpression']}],
            'no-trailing-spaces': 'error',
            'no-unused-vars': ['error', {argsIgnorePattern: '^_', caughtErrors: 'none'}],
            'no-var': 'error',
            'object-curly-spacing': ['error', 'never'],
            'prefer-const': 'error',
            quotes: ['error', 'single', {avoidEscape: true}],
            semi: ['error', 'always'],
        },
    },
    {
        files: ['tests/**', 'tools/**', 'eslint.config.js'],
        languageOptions: {globals: globals.node},
    },
];
