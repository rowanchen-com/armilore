import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
  'login.username': 'Username',
  'login.usernamePlaceholder': 'Enter administrator username',
  'login.password': 'Password',
  'login.passwordPlaceholder': 'Enter password',
  'login.mfaCode': 'Two-Factor Code',
  'login.mfaPlaceholder': 'Enter 6-digit authenticator code',
  'login.submit': 'Sign In',
  'login.signingIn': 'Signing in...',
  'login.error': 'Invalid username or password',
} satisfies Messages<typeof source>;
