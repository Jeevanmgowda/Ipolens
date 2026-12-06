export type InvestorCategory = 'Retail' | 'sNII' | 'bNII' | 'Institutional';

export interface User {
  id: string;
  name: string;
  email: string;
  /** Verified mobile number (E.164), when the account has one. */
  phone?: string;
  avatarUrl?: string;
  role: 'retail' | 'hni' | 'institutional' | 'admin';
  investorCategory: InvestorCategory;
  primaryPan?: string;
  panCount?: number;
  dematCount?: number;
  createdAt: string;
}

export interface SignInCredentials {
  email: string;
  password: string;
  rememberMe?: boolean;
}

export interface SignUpCredentials {
  name: string;
  email: string;
  password: string;
  investorCategory: InvestorCategory;
  primaryPan?: string;
  termsAccepted: boolean;
}

export interface AuthResponse {
  success: boolean;
  user?: User;
  token?: string;
  error?: string;
  message?: string;
}

export interface GoogleAuthPayload {
  email?: string;
  name?: string;
  avatarUrl?: string;
  googleId?: string;
  /** Verified Google Workspace `hd` claim from a server-verified ID token (never trusted from client input). */
  hostedDomain?: string;
  investorCategory?: InvestorCategory;
  primaryPan?: string;
  credential?: string;
  nonceSlot?: string;
}

