import type { Messages } from '../types';
import type source from '../zh-CN/login';

export default {
  'login.username': 'Username',
  'login.usernamePlaceholder': 'Enter your username',
  'login.password': 'Password',
  'login.passwordPlaceholder': 'Enter password',
  'login.mfaCode': 'Two-Factor Code',
  'login.mfaPlaceholder': 'Enter 6-digit authenticator code',
  'login.submit': 'Sign In',
  'login.signingIn': 'Signing in...',
  'login.tooMany': 'Too many attempts. Wait 1 minute before signing in again.',
  'login.denied': 'This account cannot sign in right now. Contact an administrator.',
  'login.invalidCode': 'Invalid code. Enter the latest 6-digit code.',
  'login.sessionFailed':
    'Could not start a session. Check that your browser allows cookies for this site.',
  'login.unavailable': 'Sign-in is temporarily unavailable. Try again later.',
  'login.error': 'Invalid username or password',
} satisfies Messages<typeof source>;
