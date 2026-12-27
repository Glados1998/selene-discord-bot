import js from '@eslint/js';
import babelParser from '@babel/eslint-parser';
import { defineConfig } from 'eslint/config';

export default defineConfig([
    { files: ['eslint.config.js'], extends: [js.configs.recommended] },
    {
        files: ['src/**/*.ts', 'tests/**/*.ts'],
        extends: [js.configs.recommended],
        languageOptions: {
            parser: babelParser,
            parserOptions: {
                requireConfigFile: false,
                babelOptions: {
                    babelrc: false,
                    configFile: false,
                    parserOpts: { plugins: ['typescript'] },
                },
            },
        },
        rules: {
            // TypeScript checks declarations, types and unused names across the whole project.
            'no-undef': 'off',
            'no-unused-vars': 'off',
            eqeqeq: 'error',
            'no-throw-literal': 'error',
            'prefer-const': 'error',
            'no-restricted-syntax': [
                'error',
                { selector: 'TSAnyKeyword', message: 'Use a specific type or narrow unknown.' },
            ],
        },
    },
]);
