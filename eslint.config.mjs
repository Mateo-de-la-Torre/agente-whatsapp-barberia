import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    // Generado o ajeno: no se lintea.
    ignores: ['dist/**', 'node_modules/**', 'prisma/migrations/**'],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      // AGENTS.md: sin `any` salvo en bordes de terceros y con comentario del porqué.
      // Por eso es error y no advertencia: la excepción hay que silenciarla una
      // por una con una directiva, y eso obliga a escribir el motivo al lado.
      '@typescript-eslint/no-explicit-any': 'error',

      // Una variable sin usar suele ser un resto de refactor. Se permite
      // ignorarla a propósito prefijándola con guion bajo.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    // El seed y los scripts imprimen por consola: es su interfaz.
    files: ['prisma/**/*.ts', 'src/simulador/**/*.ts', 'src/export/**/*.ts'],
    rules: { 'no-console': 'off' },
  },

  // Último: apaga todo lo que choque con el formateo de Prettier.
  prettier,
);
