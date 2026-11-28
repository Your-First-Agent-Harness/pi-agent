import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules', 'dist', 'coverage', 'eslint.config.js'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // 裸 console 无法被统一采集，输出一律走 logger（内部使用 process.stderr.write）
      'no-console': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // 接口方法以 Promise 为契约（如 Provider.complete），同步分支不需要 await
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // Demo/验收脚本是进程入口，控制台就是它的输出通道
    files: ['scripts/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },
);
