import React, { useEffect, useRef, useState } from 'react';
import {
  signInWithPhoneNumber,
  linkWithCredential,
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  type ConfirmationResult,
} from 'firebase/auth';
import {
  QrCode as QrCodeIcon,
  ArrowRight,
  ArrowLeft,
  Check,
  CheckCircle2,
  Phone,
  Lock,
  Mail,
  ShieldOff,
  RefreshCw,
  Eye,
  EyeOff,
  Sun,
  ParkingCircle,
  Truck,
  Maximize2,
  AlertTriangle,
  MessageCircle,
  MessageSquare,
  Bell,
  Star,
  Share2,
  Car,
} from 'lucide-react';
import { auth, getRecaptchaVerifier } from '../lib/firebase';
import { api, ApiError } from '../lib/api';
import { ScanResultCard, ScanHeader, type CallTarget } from '../components/ScanResultCard';
import {
  isValidName,
  isValidPhone,
  isValidEmail,
  isValidPlate,
  getNewEmailError,
  getPasswordError,
  VALIDATION_MESSAGES,
  PASSWORD_HINT,
  getAuthErrorMessage,
  toE164Phone,
} from '../lib/validation';
import { PhoneInput } from '../components/PhoneInput';
import logo from '../assets/images/logo.png';
import carIcon from '../assets/images/caricon.png';
import carPlatePhoto from '../assets/images/carnp.jpeg';

const WHATSAPP_SUPPORT_NUMBER = '919973878399';

const VEHICLE_TYPES = ['Car', 'Bike', 'Scooter', 'Truck', 'Bus', 'Other'];

const CONTACT_REASONS = [
  { label: 'The lights of this car are on.', icon: Sun },
  { label: 'The car is in no parking.', icon: ParkingCircle },
  { label: 'The car is getting towed.', icon: Truck },
  { label: 'The window or car is open.', icon: Maximize2 },
  { label: 'Something wrong with this car.', icon: AlertTriangle },
];

const RECAPTCHA_CONTAINER_ID = 'qr-activation-recaptcha';

/**
 * Temporary switch: set back to `true` to restore OTP verification during QR activation.
 * While it is `false` the mobile number is saved WITHOUT being verified, and a new owner's
 * account is created from the email + password in step 4 (so they log in with email).
 */
const OTP_VERIFICATION_ENABLED: boolean = false;

type Stage = 'loading' | 'invalid' | 'disabled' | 'inactive-prompt' | 'wizard' | 'success' | 'details';

interface VehicleData {
  registration: string;
  nickname: string | null;
  vehicleType: string | null;
  brand: string | null;
  model: string | null;
  fuelType: string | null;
  color: string | null;
}

/** Shape returned by GET /:code/details and POST /:code/activate — no phone numbers. */
interface DetailsData {
  owner: { fullName: string };
  vehicle: VehicleData;
  emergencyContacts: { name: string; role: string | null }[];
}

const CardShell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="min-h-screen w-full bg-[#FAFAF9] flex flex-col items-center px-4 py-10 sm:py-16 font-['Hanken_Grotesk']">
    <div className="w-full max-w-md space-y-6">
      <div className="flex flex-col items-center gap-2 text-center">
        <a href="/" className="cursor-pointer">
          <img src={logo} alt="ScanConnect" className="h-9 w-auto object-contain" />
        </a>
      </div>
      {children}
    </div>
  </div>
);

/**
 * Shown once someone has already picked a contact method (Masked Call or
 * Message) from the inline choice on the details card. Internal screens:
 *  1. "verify" — enter the last 4 registration digits, plus (for a masked
 *     call only) the caller's own phone number, so a future Knowlarity
 *     SR-number/click-to-call integration has a real request to connect.
 *  2. "reason" — pick why the owner is being contacted, shown for both
 *     methods once verification passes.
 *  3a. "call" — a 90-second countdown and a "Call <number>" button that opens
 *      the phone's own dialer (masked call only).
 *  3b. "sent" — confirmation screen after a WhatsApp message is opened.
 *
 * Both flows are verified and executed server-side (/masked-call via
 * Knowlarity, /message via Gupshup), so the owner's number never reaches the
 * browser.
 */
const CallVerifyModal: React.FC<{
  code: string;
  target: CallTarget;
  method: 'call' | 'message';
  /** Masked registration prefix shown next to the last-4 input, e.g. "JH05ED" from "JH05ED••••". */
  platePrefix: string;
  onClose: () => void;
}> = ({ code, target, method, platePrefix, onClose }) => {
  const [screen, setScreen] = useState<'verify' | 'reason' | 'call' | 'sent'>('verify');
  const [last4, setLast4] = useState('');
  const [callerPhone, setCallerPhone] = useState('');
  const [reason, setReason] = useState(CONTACT_REASONS[0].label);
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [callNumber, setCallNumber] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(90);
  const [callerPhoneTouched, setCallerPhoneTouched] = useState(false);

  const callerPhoneError =
    method === 'call' && !isValidPhone(callerPhone) ? VALIDATION_MESSAGES.phone : '';

  useEffect(() => {
    if (screen !== 'call') return;
    if (secondsLeft <= 0) {
      onClose();
      return;
    }
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [screen, secondsLeft, onClose]);

  const handleMaskedCall = async () => {
    setIsSubmitting(true);
    try {
      const result = await api.post<{ virtualNumber: string }>(`/api/qr/${code}/masked-call`, {
        last4,
        callerPhone,
        target,
      });
      setCallNumber(result.virtualNumber);
      setSecondsLeft(90);
      setScreen('call');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not place the call. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerify = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setCallerPhoneTouched(true);
    if (method === 'call') {
      if (callerPhoneError) {
        setErrorMsg('Please fix the highlighted field before continuing.');
        return;
      }
      void handleMaskedCall();
      return;
    }
    // Message (WhatsApp) asks for a reason next; the last-4 check happens
    // server-side when the message is sent.
    setCallerPhoneTouched(true);
    setScreen('reason');
  };

  const handleSendReason = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setIsSubmitting(true);
    try {
      await api.post(`/api/qr/${code}/message`, { last4, reason, target });
      setScreen('sent');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send the message. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Screen: confirmation after a WhatsApp message has been opened.
  if (screen === 'sent') {
    return (
      <div className="min-h-screen w-full bg-[#F5F4F1] font-['Hanken_Grotesk']">
        <ScanHeader />
        <div className="max-w-md mx-auto px-4 py-6 space-y-4">
          <div className="bg-white rounded-2xl p-6 space-y-3 text-center shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
            <div className="w-14 h-14 rounded-full bg-[#25D366]/15 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-[#25D366]" />
            </div>
            <div className="space-y-1">
              <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">Message sent</h1>
              <p className="text-sm text-[#9CA3AF]">Thank you for helping. The owner has been notified.</p>
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 flex gap-3 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
            <div className="w-10 h-10 rounded-full bg-[#F5F4F1] flex items-center justify-center shrink-0">
              <Car className="w-5 h-5 text-[#5D5F5F]" />
            </div>
            <div className="space-y-2 min-w-0">
              <div>
                <p className="text-sm font-bold text-[#1B1C1C]">Notification sent to the owner of the vehicle</p>
                <p className="text-xs text-[#9CA3AF]">WhatsApp, SMS and app alert were sent where available.</p>
              </div>
              <span className="inline-block bg-[#F5F4F1] rounded-full px-3 py-1 text-xs font-mono font-bold text-[#1B1C1C]">
                Plate {platePrefix}
                {last4}
              </span>
              <div className="flex flex-wrap gap-2 pt-1">
                <span className="inline-flex items-center gap-1.5 bg-[#EFFBF4] text-[#1A8754] text-xs font-bold px-3 py-1.5 rounded-full">
                  <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                </span>
                <span className="inline-flex items-center gap-1.5 bg-[#EFFBF4] text-[#1A8754] text-xs font-bold px-3 py-1.5 rounded-full">
                  <MessageSquare className="w-3.5 h-3.5" /> SMS
                </span>
                <span className="inline-flex items-center gap-1.5 bg-[#EFFBF4] text-[#1A8754] text-xs font-bold px-3 py-1.5 rounded-full">
                  <Bell className="w-3.5 h-3.5" /> App
                </span>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 space-y-3 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
            <div>
              <p className="text-sm font-bold text-[#1B1C1C]">Spread the word</p>
              <p className="text-xs text-[#9CA3AF]">Know someone who&apos;d find this useful? Share Scan Connect.</p>
            </div>
            <a
              href={`https://wa.me/?text=${encodeURIComponent('Check out Scan Connect — a QR tag that lets people reach vehicle owners without ever seeing their phone number. https://scanconnect.in')}`}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full h-[46px] bg-[#EFFBF4] text-[#1A8754] rounded-full font-bold text-sm flex items-center justify-center gap-2 cursor-pointer hover:bg-[#25D366]/15 transition-colors"
            >
              <Share2 className="w-4 h-4" /> Share on WhatsApp
            </a>
          </div>

          <div className="bg-white rounded-2xl p-4 space-y-3 shadow-[0_1px_3px_rgba(0,0,0,0.06)] text-center">
            <div className="flex items-center justify-center gap-1 text-[#F2CC0C]">
              <Star className="w-4 h-4 fill-current" />
              <p className="text-sm font-bold text-[#1B1C1C]">Rate us</p>
            </div>
            <p className="text-xs text-[#9CA3AF]">A quick 5-star review on the Play Store or App Store helps a lot.</p>
            <div className="grid grid-cols-2 gap-2">
              <div className="h-[42px] bg-[#1B1C1C] rounded-lg flex items-center justify-center text-white text-xs font-bold">
                Google Play
              </div>
              <div className="h-[42px] bg-[#1B1C1C] rounded-lg flex items-center justify-center text-white text-xs font-bold">
                App Store
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-full font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95"
          >
            Done
          </button>
        </div>
      </div>
    );
  }

  // Screen: countdown + call button, after a masked call has been set up.
  if (screen === 'call' && callNumber) {
    return (
      <div className="min-h-screen w-full bg-[#F5F4F1] font-['Hanken_Grotesk']">
        <ScanHeader />
        <div className="max-w-md mx-auto px-4 py-6 space-y-4">
          <div className="bg-white rounded-2xl p-6 space-y-4 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
            <div className="space-y-1">
              <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">{target.kind === 'owner' ? 'Call the vehicle owner' : 'Call the emergency contact'}</h1>
              <p className="text-sm text-[#9CA3AF]">
                You have <span className="font-bold text-[#1B1C1C]">{secondsLeft}</span> seconds. Abuse will block
                your number.
              </p>
            </div>

            <div className="bg-[#F5F4F1] rounded-2xl p-4 space-y-2">
              <p className="text-xs font-bold text-[#5D5F5F]">You can get blocked for:</p>
              <ul className="text-xs text-[#5F5E5E] space-y-1 list-disc list-inside">
                <li>Test / prank calls</li>
                <li>Spam</li>
                {target.kind === 'owner' && <li>Buying, selling or renting the vehicle</li>}
              </ul>
            </div>

            <p className="text-xs text-[#5F5E5E] text-center">
              Call from <span className="font-bold">{callerPhone}</span> — the same number you entered. The owner will
              never see your number, and you won&apos;t see theirs.
            </p>

            <a
              href={`tel:${callNumber}`}
              className="w-full h-[52px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-full font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95 flex items-center justify-center gap-2"
            >
              Call {callNumber}
            </a>

            <button
              type="button"
              onClick={onClose}
              className="w-full h-[44px] text-[#5D5F5F] font-bold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Screen: pick a reason for contacting the owner, shown after verification.
  if (screen === 'reason') {
    return (
      <div className="min-h-screen w-full bg-[#F5F4F1] font-['Hanken_Grotesk']">
        <ScanHeader />
        <div className="max-w-md mx-auto px-4 py-6">
          <form onSubmit={handleSendReason} className="bg-white rounded-2xl p-6 space-y-4 shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
            <div className="space-y-1">
              <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">Why contact the vehicle owner?</h1>
              <p className="text-sm text-[#9CA3AF]">This is shared with the owner along with your message.</p>
            </div>

            <div className="space-y-2">
              {CONTACT_REASONS.map(({ label, icon: Icon }) => (
                <label
                  key={label}
                  className={`flex items-center gap-3 px-3.5 py-3 rounded-xl border cursor-pointer transition-colors ${
                    reason === label ? 'border-[#F2CC0C] bg-[#FFFCEB]' : 'border-[#E4E2E2] bg-white'
                  }`}
                >
                  <Icon className="w-4.5 h-4.5 text-[#5D5F5F] shrink-0" />
                  <span className="flex-1 text-sm font-semibold text-[#1B1C1C]">{label}</span>
                  <input
                    type="radio"
                    name="reason"
                    checked={reason === label}
                    onChange={() => setReason(label)}
                    className="w-4 h-4 accent-[#F2CC0C]"
                  />
                </label>
              ))}
            </div>

            {errorMsg && <p className="text-sm font-semibold text-red-600 text-center">{errorMsg}</p>}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full h-[52px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-full font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95 disabled:opacity-60"
            >
              {isSubmitting ? 'Sending...' : 'Send message'}
            </button>

            <button type="button" onClick={onClose} className="w-full h-[40px] text-[#5D5F5F] font-bold cursor-pointer">
              Cancel
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Screen: verify last-4 digits (+ caller's phone for a masked call).
  return (
    <div className="min-h-screen w-full bg-[#F5F4F1] font-['Hanken_Grotesk']">
      <ScanHeader />
      <div className="max-w-md mx-auto px-4 py-6">
        <div className="bg-white rounded-2xl overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
          <div className="h-40 relative overflow-hidden">
            <img src={carPlatePhoto} alt="Vehicle number plate" className="w-full h-full object-cover object-bottom" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/20 via-transparent to-transparent" />
          </div>

          <form onSubmit={handleVerify} className="p-6 space-y-4">
            <div className="space-y-1">
              <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">Verify the plate number</h1>
              <p className="text-sm text-[#9CA3AF]">Enter the last 4 digits of the vehicle plate.</p>
            </div>

            <div className="flex items-stretch gap-2">
              <div className="flex items-center px-3 h-[54px] bg-[#F5F4F1] rounded-lg">
                <span className="font-mono font-bold text-base text-[#1B1C1C] tracking-wide">{platePrefix}</span>
              </div>
              <input
                type="text"
                required
                maxLength={4}
                autoFocus
                value={last4}
                onChange={(e) => {
                  setLast4(e.target.value.toUpperCase());
                  setErrorMsg('');
                }}
                placeholder="LAST 4 DIGITS"
                className="flex-1 h-[54px] text-center text-sm font-bold tracking-[2px] uppercase bg-white border-2 border-[#1B1C1C] rounded-lg outline-none focus:ring-2 focus:ring-[#FFED00] placeholder:text-[#9CA3AF] placeholder:tracking-[2px] placeholder:font-bold"
              />
            </div>

            {method === 'call' && (
              <div className="space-y-1">
                <label className="text-xs font-bold text-[#5D5F5F]">
                  Your phone <span className="font-normal text-[#9CA3AF]">· needed for a masked call</span>
                </label>
                <PhoneInput
                  required
                  value={callerPhone}
                  onChange={(v) => {
                    setCallerPhone(v);
                    setErrorMsg('');
                  }}
                  onBlur={() => setCallerPhoneTouched(true)}
                  hasError={callerPhoneTouched && !!callerPhoneError}
                  className="h-[48px]"
                />
                {callerPhoneTouched && callerPhoneError && (
                  <p className="text-xs font-semibold text-red-600">{callerPhoneError}</p>
                )}
              </div>
            )}

            {errorMsg && <p className="text-sm font-semibold text-red-600 text-center">{errorMsg}</p>}

            <button
              type="submit"
              disabled={
                isSubmitting ||
                last4.length !== 4 ||
                (method === 'call' && !callerPhone.trim())
              }
              className="w-full h-[52px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-full font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95 disabled:opacity-60"
            >
              {isSubmitting ? 'Loading...' : 'Continue'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="w-full h-[40px] text-[#5D5F5F] font-bold cursor-pointer"
            >
              Cancel
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

/** 4-step stepper header shared by every step of the activation wizard, styled after the reference flow's dot-and-line progress bar. */
const WizardStepper: React.FC<{ step: 1 | 2 | 3 | 4 }> = ({ step }) => (
  <div className="flex items-center justify-center gap-2">
    {[1, 2, 3, 4].map((n) => (
      <React.Fragment key={n}>
        <div
          className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
            step === n ? 'bg-[#FFED00] text-[#1B1C1C]' : step > n ? 'bg-[#FFED00]/30 text-[#736B00]' : 'bg-[#E9E8E7] text-[#6B7280]'
          }`}
        >
          {step > n ? <Check className="w-4 h-4" /> : n}
        </div>
        {n < 4 && <div className="w-6 h-[2px] bg-[#CCC7AA]" />}
      </React.Fragment>
    ))}
  </div>
);

const ActivationWizard: React.FC<{ code: string; onDone: (r: DetailsData) => void }> = ({ code, onDone }) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Step 1: vehicle
  const [vehicleType, setVehicleType] = useState('');
  const [registration, setRegistration] = useState('');
  const [vehicleBrand, setVehicleBrand] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [vehicleFuelType, setVehicleFuelType] = useState('');
  const [vehicleColor, setVehicleColor] = useState('');

  // Step 2: phone + OTP
  const [mobileNumber, setMobileNumber] = useState('');
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [isOtpSent, setIsOtpSent] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [otpTimer, setOtpTimer] = useState(30);
  const [confirmation, setConfirmation] = useState<ConfirmationResult | null>(null);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [isPhoneVerified, setIsPhoneVerified] = useState(false);
  // Set from /phone-session's response once OTP verifies — a non-empty
  // fullName means this phone number already belongs to a completed
  // account (registerPhoneUser only leaves fullName blank for a brand-new
  // phone-only signup), so "Complete Your Profile" (Step 4) can be skipped
  // entirely instead of asking an existing user to set a new email/password.
  const [existingFullName, setExistingFullName] = useState<string | null>(null);
  const otpInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (!isOtpSent || otpTimer <= 0) return;
    const interval = setInterval(() => setOtpTimer((t) => t - 1), 1000);
    return () => clearInterval(interval);
  }, [isOtpSent, otpTimer]);

  // Step 3: emergency contacts (Family required, Friend optional)
  const [familyName, setFamilyName] = useState('');
  const [familyPhone, setFamilyPhone] = useState('');
  const [friendName, setFriendName] = useState('');
  const [friendPhone, setFriendPhone] = useState('');
  const [contactsSkipped, setContactsSkipped] = useState(false);

  // Step 4: complete profile
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Touched state so the wizard highlights exactly which field blocked
  // advancing, instead of only disabling the Next button with no reason.
  const [step1Touched, setStep1Touched] = useState({ vehicleType: false, registration: false });
  const [step2Touched, setStep2Touched] = useState(false);
  const [step3Touched, setStep3Touched] = useState({
    familyName: false,
    familyPhone: false,
    friendName: false,
    friendPhone: false,
  });
  const [step4Touched, setStep4Touched] = useState({
    firstName: false,
    lastName: false,
    email: false,
    password: false,
    confirmPassword: false,
  });

  const step1Errors = {
    vehicleType: vehicleType.trim() ? '' : 'Select a vehicle type',
    registration:
      registration.trim().length === 0
        ? 'Enter your vehicle registration number'
        : isValidPlate(registration)
          ? ''
          : 'Enter a valid number plate, e.g. MH12AB1234',
  };
  const step1Valid = !step1Errors.vehicleType && !step1Errors.registration;

  const mobileNumberError = isValidPhone(mobileNumber) ? '' : VALIDATION_MESSAGES.phone;

  const hasFriendContact = friendName.trim().length > 0 || friendPhone.trim().length > 0;
  const step3Errors = {
    familyName: contactsSkipped || isValidName(familyName) ? '' : VALIDATION_MESSAGES.name,
    familyPhone: contactsSkipped || isValidPhone(familyPhone) ? '' : VALIDATION_MESSAGES.phone,
    friendName: !hasFriendContact || isValidName(friendName) ? '' : VALIDATION_MESSAGES.name,
    friendPhone: !hasFriendContact || isValidPhone(friendPhone) ? '' : VALIDATION_MESSAGES.phone,
  };
  const step3Valid =
    !step3Errors.familyName && !step3Errors.familyPhone && !step3Errors.friendName && !step3Errors.friendPhone;

  const step4Errors = {
    firstName: isValidName(firstName) ? '' : 'Enter a valid first name (letters only)',
    lastName: isValidName(lastName) ? '' : 'Enter a valid last name (letters only)',
    email: getNewEmailError(email),
    password: getPasswordError(password),
    confirmPassword: password === confirmPassword ? '' : VALIDATION_MESSAGES.passwordMismatch,
  };
  const step4Valid =
    !step4Errors.firstName &&
    !step4Errors.lastName &&
    !step4Errors.email &&
    !step4Errors.password &&
    !step4Errors.confirmPassword;

  /** Step 2 while OTP is switched off: no code is sent, just validate and move on. */
  const continueWithoutOtp = async () => {
    setStep2Touched(true);
    if (mobileNumberError) {
      setSubmitError('Please fix the highlighted field before continuing.');
      return;
    }
    setSubmitError('');
    setIsVerifyingOtp(true);
    try {
      // Someone already logged in activates on that account and skips "Complete Your Profile".
      setExistingFullName(null);
      if (auth.currentUser) {
        const me = await api.get<{ user: { fullName: string; email: string; mobileNumber: string | null } }>('/api/auth/me');
        const fullName = me.user.fullName.trim();
        if (fullName) {
          if (!me.user.mobileNumber) {
            // The owner must be reachable, so save the number typed here.
            const idToken = await auth.currentUser.getIdToken();
            await api.post('/api/auth/register', {
              idToken,
              fullName,
              email: me.user.email,
              mobileNumber: toE164Phone(mobileNumber),
            });
          }
          setExistingFullName(fullName);
        }
      }
      setStep(3);
    } catch (err) {
      // A login with no account behind it (e.g. an earlier attempt that failed) is treated as new.
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) setStep(3);
      else setSubmitError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  const sendOtp = async () => {
    setStep2Touched(true);
    if (mobileNumberError) {
      setSubmitError('Please fix the highlighted field before continuing.');
      return;
    }
    setSubmitError('');
    setIsSendingOtp(true);
    try {
      const verifier = getRecaptchaVerifier(RECAPTCHA_CONTAINER_ID);
      const result = await signInWithPhoneNumber(auth, toE164Phone(mobileNumber), verifier);
      setConfirmation(result);
      setIsOtpSent(true);
      setOtpDigits(['', '', '', '', '', '']);
      setOtpTimer(30);
      setTimeout(() => otpInputRefs.current[0]?.focus(), 100);
    } catch (err) {
      setSubmitError(getAuthErrorMessage(err, 'Failed to send OTP.'));
    } finally {
      setIsSendingOtp(false);
    }
  };

  // Lets the user go back and fix a mistyped mobile number after the OTP has
  // already been sent, instead of being stuck waiting out the resend timer
  // or reloading the whole wizard.
  const handleEditPhoneNumber = () => {
    setIsOtpSent(false);
    setConfirmation(null);
    setOtpDigits(['', '', '', '', '', '']);
    setSubmitError('');
    setStep2Touched(false);
  };

  const handleOtpDigitChange = (index: number, value: string) => {
    if (!/^\d*$/.test(value)) return;
    const next = [...otpDigits];
    next[index] = value.slice(-1);
    setOtpDigits(next);
    setSubmitError('');
    if (value && index < 5) otpInputRefs.current[index + 1]?.focus();
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    }
  };

  const handleVerifyOtp = async () => {
    const code = otpDigits.join('');
    if (code.length < 6) {
      setSubmitError('Please enter all 6 digits of the OTP code.');
      return;
    }
    if (!confirmation) {
      setSubmitError('OTP session expired. Please resend the code.');
      return;
    }
    setIsVerifyingOtp(true);
    setSubmitError('');
    try {
      const credential = await confirmation.confirm(code);
      const idToken = await credential.user.getIdToken();
      const { user } = await api.post<{ user: { fullName: string } }>('/api/auth/phone-session', { idToken });
      setExistingFullName(user.fullName.trim() || null);
      setIsPhoneVerified(true);
      setStep(3);
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
      } else {
        setSubmitError(getAuthErrorMessage(err, 'Verification failed. Please try again.'));
      }
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  // Shared by both finish paths — vehicle + emergency contacts never depend
  // on whether this is a brand-new or already-registered account.
  const activateQrCode = async (fullName: string, skipContacts = contactsSkipped) => {
    const payload = {
      personal: { fullName },
      emergencyContacts: skipContacts
        ? []
        : [
            { kind: 'new' as const, name: familyName.trim(), phone: familyPhone.trim(), role: 'Family' },
            ...(friendName.trim() && friendPhone.trim()
              ? [{ kind: 'new' as const, name: friendName.trim(), phone: friendPhone.trim(), role: 'Friend' }]
              : []),
          ],
      vehicle: {
        registration: registration.trim().toUpperCase(),
        vehicleType: vehicleType.trim(),
        brand: vehicleBrand.trim() || undefined,
        model: vehicleModel.trim() || undefined,
        fuelType: vehicleFuelType.trim() || undefined,
        color: vehicleColor.trim() || undefined,
      },
    };
    const result = await api.post<DetailsData>(`/api/qr/${code}/activate`, payload);
    onDone(result);
  };

  /** "Complete Your Profile" while OTP is switched off: create an email/password account. */
  const createAccountWithoutOtp = async (fullName: string, accountEmail: string) => {
    const credential = await createUserWithEmailAndPassword(auth, accountEmail, password);
    try {
      const idToken = await credential.user.getIdToken();
      await api.post('/api/auth/register', {
        idToken,
        fullName,
        email: accountEmail,
        mobileNumber: toE164Phone(mobileNumber),
      });
    } catch (err) {
      // e.g. the mobile number is already registered: remove the half-made login so a retry works.
      await credential.user.delete().catch(() => {});
      throw err;
    }
  };

  const handleFinish = async () => {
    setSubmitError('');
    setIsSubmitting(true);
    try {
      if (!OTP_VERIFICATION_ENABLED) {
        const fullName = `${firstName.trim()} ${lastName.trim()}`.trim();
        await createAccountWithoutOtp(fullName, email.trim().toLowerCase());
        await activateQrCode(fullName);
        return;
      }
      if (!auth.currentUser) {
        throw new Error('Your session expired. Please verify your phone number again.');
      }

      // Link an email/password credential to the phone-authed Firebase user,
      // then fill in the real name/email that /phone-session left as
      // placeholders, so the account is fully usable going forward.
      const accountEmail = email.trim().toLowerCase();
      const credential = EmailAuthProvider.credential(accountEmail, password);
      await linkWithCredential(auth.currentUser, credential);
      const idToken = await auth.currentUser.getIdToken(true);
      const fullName = `${firstName.trim()} ${lastName.trim()}`.trim();
      await api.post('/api/auth/register', { idToken, fullName, email: accountEmail });

      await activateQrCode(fullName);
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
      } else {
        setSubmitError(getAuthErrorMessage(err, 'Failed to activate. Please try again.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // This phone number already belongs to a completed account (see
  // existingFullName above) — skip "Complete Your Profile" (Step 4)
  // entirely, since asking them to set a brand-new email/password would
  // either conflict with their existing credential or be redundant.
  const handleFinishForExistingAccount = async (skipContacts = false) => {
    if (!existingFullName) return;
    setSubmitError('');
    setIsSubmitting(true);
    try {
      await activateQrCode(existingFullName, skipContacts);
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
      } else {
        setSubmitError(getAuthErrorMessage(err, 'Failed to activate. Please try again.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <WizardStepper step={step} />

      {step === 1 && (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <h1 className="font-['Rubik'] font-bold text-lg text-[#1B1C1C]">Activate Your QR Sticker</h1>
            <p className="text-xs text-[#5F5E5E]">
              Code <span className="font-bold text-[#1B1C1C]">{code}</span>
            </p>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">Vehicle Type</label>
            <select
              value={vehicleType}
              onChange={(e) => setVehicleType(e.target.value)}
              onBlur={() => setStep1Touched((t) => ({ ...t, vehicleType: true }))}
              className={`w-full h-[46px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 cursor-pointer ${
                step1Touched.vehicleType && step1Errors.vehicleType
                  ? 'border-red-500 focus:ring-red-400'
                  : 'border-[#CCC7AA] focus:ring-[#FFED00]'
              }`}
            >
              <option value="">Select vehicle type</option>
              {VEHICLE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            {step1Touched.vehicleType && step1Errors.vehicleType && (
              <p className="text-xs font-semibold text-red-600">{step1Errors.vehicleType}</p>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">Vehicle Registration Number</label>
            <input
              type="text"
              value={registration}
              onChange={(e) => setRegistration(e.target.value.toUpperCase())}
              onBlur={() => setStep1Touched((t) => ({ ...t, registration: true }))}
              placeholder="e.g. KA01AB1234"
              className={`w-full h-[46px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                step1Touched.registration && step1Errors.registration
                  ? 'border-red-500 focus:ring-red-400'
                  : 'border-[#CCC7AA] focus:ring-[#FFED00]'
              }`}
            />
            {step1Touched.registration && step1Errors.registration && (
              <p className="text-xs font-semibold text-red-600">{step1Errors.registration}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                Brand <span className="text-[#9CA3AF] font-normal">(Optional)</span>
              </label>
              <input
                type="text"
                value={vehicleBrand}
                onChange={(e) => setVehicleBrand(e.target.value)}
                placeholder="e.g. Maruti Suzuki"
                className="w-full h-[46px] px-3 bg-white border border-[#CCC7AA] rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#FFED00]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                Model <span className="text-[#9CA3AF] font-normal">(Optional)</span>
              </label>
              <input
                type="text"
                value={vehicleModel}
                onChange={(e) => setVehicleModel(e.target.value)}
                placeholder="e.g. Swift"
                className="w-full h-[46px] px-3 bg-white border border-[#CCC7AA] rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#FFED00]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                Fuel Type <span className="text-[#9CA3AF] font-normal">(Optional)</span>
              </label>
              <input
                type="text"
                value={vehicleFuelType}
                onChange={(e) => setVehicleFuelType(e.target.value)}
                placeholder="e.g. Petrol"
                className="w-full h-[46px] px-3 bg-white border border-[#CCC7AA] rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#FFED00]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                Color <span className="text-[#9CA3AF] font-normal">(Optional)</span>
              </label>
              <input
                type="text"
                value={vehicleColor}
                onChange={(e) => setVehicleColor(e.target.value)}
                placeholder="e.g. White"
                className="w-full h-[46px] px-3 bg-white border border-[#CCC7AA] rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#FFED00]"
              />
            </div>
          </div>

          {submitError && <p className="text-sm font-semibold text-red-600">{submitError}</p>}

          <button
            onClick={() => {
              setStep1Touched({ vehicleType: true, registration: true });
              if (step1Valid) setStep(2);
            }}
            className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            Next — Enter Your Details <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="text-center space-y-1">
            <h1 className="font-['Rubik'] font-bold text-lg text-[#1B1C1C]">Your Details</h1>
            <p className="text-xs text-[#5F5E5E]">
              Vehicle: <span className="font-bold text-[#1B1C1C]">{registration}</span>
            </p>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-[#5D5F5F]">Mobile Number</label>
              {isOtpSent && (
                <button
                  type="button"
                  onClick={handleEditPhoneNumber}
                  className="text-xs font-bold text-[#1B1C1C] hover:underline cursor-pointer"
                >
                  Edit
                </button>
              )}
            </div>
            <PhoneInput
              required
              disabled={isOtpSent}
              value={mobileNumber}
              onChange={setMobileNumber}
              onBlur={() => setStep2Touched(true)}
              hasError={step2Touched && !!mobileNumberError && !isOtpSent}
            />
            {step2Touched && mobileNumberError && !isOtpSent && (
              <p className="text-xs font-semibold text-red-600">{mobileNumberError}</p>
            )}
          </div>

          {!OTP_VERIFICATION_ENABLED ? (
            <button
              onClick={continueWithoutOtp}
              disabled={isVerifyingOtp}
              className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {isVerifyingOtp ? 'Please wait...' : 'Continue'} <ArrowRight className="w-4 h-4" />
            </button>
          ) : !isOtpSent ? (
            <button
              onClick={sendOtp}
              disabled={isSendingOtp}
              className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {isSendingOtp ? 'Sending OTP...' : 'Send OTP via WhatsApp/SMS'}
            </button>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-[#5F5E5E] text-center">
                OTP sent to your phone. Check your messages.
              </p>
              <div className="flex justify-between gap-2">
                {otpDigits.map((digit, index) => (
                  <input
                    key={index}
                    type="text"
                    maxLength={1}
                    value={digit}
                    ref={(el) => {
                      otpInputRefs.current[index] = el;
                    }}
                    onChange={(e) => handleOtpDigitChange(index, e.target.value)}
                    onKeyDown={(e) => handleOtpKeyDown(index, e)}
                    className="w-full h-12 text-center text-lg font-bold bg-white border border-[#CCC7AA] rounded-lg outline-none focus:ring-2 focus:ring-[#FFED00]"
                  />
                ))}
              </div>

              <button
                onClick={handleVerifyOtp}
                disabled={isVerifyingOtp}
                className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {isVerifyingOtp ? 'Verifying...' : 'Verify & Activate QR'}
              </button>

              <div className="flex items-center justify-between text-xs text-[#5F5E5E]">
                <span>Didn&apos;t receive code?</span>
                {otpTimer > 0 ? (
                  <span className="font-bold text-[#1B1C1C]">Resend in {otpTimer}s</span>
                ) : (
                  <button
                    type="button"
                    onClick={sendOtp}
                    className="flex items-center gap-1 text-[#1B1C1C] font-bold hover:underline cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Resend OTP
                  </button>
                )}
              </div>
            </div>
          )}

          <div id={RECAPTCHA_CONTAINER_ID} />

          {submitError && <p className="text-sm font-semibold text-red-600 text-center">{submitError}</p>}

          {!isOtpSent && (
            <button
              onClick={() => setStep(1)}
              className="w-full h-[44px] border border-[#1B1C1C] rounded-lg font-bold text-[#1B1C1C] cursor-pointer flex items-center justify-center gap-2"
            >
              <ArrowLeft className="w-4 h-4" /> Back to vehicle details
            </button>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <div className="text-center space-y-1">
            <h1 className="font-['Rubik'] font-bold text-lg text-[#1B1C1C]">Emergency Contacts</h1>
            <p className="text-xs text-[#5F5E5E]">
              If something urgent happens with your vehicle, scanners can reach your nominated contacts — without
              seeing their numbers.
            </p>
          </div>

          <div className="space-y-3 border border-[#CCC7AA] rounded-lg p-3">
            <p className="text-xs font-bold text-[#5D5F5F]">
              Family contact <span className="text-red-500">*</span>
            </p>
            <p className="text-[10px] text-[#9CA3AF] -mt-2">
              Just a name and number — you can fine-tune later in your dashboard.
            </p>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">Contact Name</label>
              <input
                type="text"
                value={familyName}
                onChange={(e) => setFamilyName(e.target.value.replace(/[^A-Za-z .'-]/g, ''))}
                onBlur={() => setStep3Touched((t) => ({ ...t, familyName: true }))}
                placeholder="e.g. Priya Sharma"
                className={`w-full h-[42px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step3Touched.familyName && step3Errors.familyName
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              {step3Touched.familyName && step3Errors.familyName && (
                <p className="text-xs font-semibold text-red-600">{step3Errors.familyName}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">Mobile Number</label>
              <PhoneInput
                value={familyPhone}
                onChange={setFamilyPhone}
                onBlur={() => setStep3Touched((t) => ({ ...t, familyPhone: true }))}
                hasError={step3Touched.familyPhone && !!step3Errors.familyPhone}
                className="h-[42px]"
              />
              {step3Touched.familyPhone && step3Errors.familyPhone && (
                <p className="text-xs font-semibold text-red-600">{step3Errors.familyPhone}</p>
              )}
            </div>
          </div>

          <div className="space-y-3 border border-[#CCC7AA] rounded-lg p-3">
            <p className="text-xs font-bold text-[#5D5F5F]">
              Friend contact <span className="text-[#9CA3AF] font-normal">(optional)</span>
            </p>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">Contact Name</label>
              <input
                type="text"
                value={friendName}
                onChange={(e) => setFriendName(e.target.value.replace(/[^A-Za-z .'-]/g, ''))}
                onBlur={() => setStep3Touched((t) => ({ ...t, friendName: true }))}
                placeholder="e.g. Arjun Mehta"
                className={`w-full h-[42px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step3Touched.friendName && step3Errors.friendName
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              {step3Touched.friendName && step3Errors.friendName && (
                <p className="text-xs font-semibold text-red-600">{step3Errors.friendName}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">Mobile Number</label>
              <PhoneInput
                value={friendPhone}
                onChange={setFriendPhone}
                onBlur={() => setStep3Touched((t) => ({ ...t, friendPhone: true }))}
                hasError={step3Touched.friendPhone && !!step3Errors.friendPhone}
                className="h-[42px]"
              />
              {step3Touched.friendPhone && step3Errors.friendPhone && (
                <p className="text-xs font-semibold text-red-600">{step3Errors.friendPhone}</p>
              )}
            </div>
          </div>

          {submitError && <p className="text-sm font-semibold text-red-600">{submitError}</p>}

          <button
            onClick={() => {
              setStep3Touched({ familyName: true, familyPhone: true, friendName: true, friendPhone: true });
              if (!step3Valid) return;
              setContactsSkipped(false);
              if (existingFullName) {
                handleFinishForExistingAccount();
              } else {
                setStep(4);
              }
            }}
            disabled={isSubmitting}
            className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {isSubmitting ? 'Activating...' : (
              <>
                Save & Continue <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setContactsSkipped(true);
              if (existingFullName) {
                handleFinishForExistingAccount(true);
              } else {
                setStep(4);
              }
            }}
            disabled={isSubmitting}
            className="w-full text-center text-xs font-bold text-[#5F5E5E] hover:underline cursor-pointer disabled:opacity-60"
          >
            Skip for now
          </button>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          <div className="text-center space-y-1">
            <h1 className="font-['Rubik'] font-bold text-lg text-[#1B1C1C]">Complete Your Profile</h1>
            <p className="text-xs text-[#5F5E5E]">Add your name and set a password to secure your account.</p>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">
              {OTP_VERIFICATION_ENABLED ? 'Username (Phone Number)' : 'Mobile Number'}
            </label>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9CA3AF]" />
              <input
                type="text"
                disabled
                value={`+91 ${mobileNumber}`}
                className="w-full h-[46px] pl-10 pr-3 bg-[#F5F3F3] border border-[#CCC7AA] rounded-lg text-sm text-[#5F5E5E] outline-none"
              />
            </div>
            <p className="text-[10px] text-[#9CA3AF]">{OTP_VERIFICATION_ENABLED
                ? 'This is your login username. It cannot be changed.'
                : 'Log in with the email and password you set below.'}</p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                First Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                onBlur={() => setStep4Touched((t) => ({ ...t, firstName: true }))}
                placeholder="Rahul"
                className={`w-full h-[44px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step4Touched.firstName && step4Errors.firstName
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              {step4Touched.firstName && step4Errors.firstName && (
                <p className="text-[10px] font-semibold text-red-600">{step4Errors.firstName}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#5D5F5F]">
                Last Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                onBlur={() => setStep4Touched((t) => ({ ...t, lastName: true }))}
                placeholder="Sharma"
                className={`w-full h-[44px] px-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step4Touched.lastName && step4Errors.lastName
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              {step4Touched.lastName && step4Errors.lastName && (
                <p className="text-[10px] font-semibold text-red-600">{step4Errors.lastName}</p>
              )}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">
              Email Address <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9CA3AF]" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => setStep4Touched((t) => ({ ...t, email: true }))}
                placeholder="you@example.com"
                className={`w-full h-[46px] pl-10 pr-3 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step4Touched.email && step4Errors.email
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
            </div>
            {step4Touched.email && step4Errors.email ? (
              <p className="text-[10px] font-semibold text-red-600">{step4Errors.email}</p>
            ) : (
              <p className="text-[10px] text-[#9CA3AF]">This email will be linked to your phone number +91 {mobileNumber}.</p>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">
              Password <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9CA3AF]" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onBlur={() => setStep4Touched((t) => ({ ...t, password: true }))}
                placeholder="At least 6 characters"
                className={`w-full h-[46px] pl-10 pr-10 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step4Touched.password && step4Errors.password
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9CA3AF] hover:text-[#1B1C1C] cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {step4Touched.password && step4Errors.password ? (
              <p className="text-[10px] font-semibold text-red-600">{step4Errors.password}</p>
            ) : (
              <p className="text-[10px] text-[#9CA3AF]">{PASSWORD_HINT}</p>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[#5D5F5F]">
              Confirm Password <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9CA3AF]" />
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onBlur={() => setStep4Touched((t) => ({ ...t, confirmPassword: true }))}
                placeholder="Type password again"
                className={`w-full h-[46px] pl-10 pr-10 bg-white border rounded-lg text-sm outline-none focus:ring-2 ${
                  step4Touched.confirmPassword && step4Errors.confirmPassword
                    ? 'border-red-500 focus:ring-red-400'
                    : 'border-[#CCC7AA] focus:ring-[#FFED00]'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9CA3AF] hover:text-[#1B1C1C] cursor-pointer"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {step4Touched.confirmPassword && step4Errors.confirmPassword && (
              <p className="text-[10px] font-semibold text-red-600">{step4Errors.confirmPassword}</p>
            )}
          </div>

          {submitError && <p className="text-sm font-semibold text-red-600">{submitError}</p>}

          <button
            onClick={() => {
              setStep4Touched({
                firstName: true,
                lastName: true,
                email: true,
                password: true,
                confirmPassword: true,
              });
              if (!step4Valid) {
                setSubmitError('Please fix the highlighted fields before continuing.');
                return;
              }
              if (OTP_VERIFICATION_ENABLED && !isPhoneVerified) {
                setSubmitError('Please verify your phone number before continuing.');
                return;
              }
              handleFinish();
            }}
            disabled={isSubmitting}
            className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] transition-colors cursor-pointer active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {isSubmitting ? 'Activating...' : 'Save & Continue'}
          </button>
        </div>
      )}
    </div>
  );
};

export const QrLandingPage: React.FC<{ code: string }> = ({ code }) => {
  const [stage, setStage] = useState<Stage>('loading');
  const [statusChecked, setStatusChecked] = useState(false);
  const [pendingStage, setPendingStage] = useState<'inactive-prompt' | 'details' | 'disabled' | null>(null);
  const [detailsData, setDetailsData] = useState<DetailsData | null>(null);
  const [callChoice, setCallChoice] = useState<{ target: CallTarget; method: 'call' | 'message' } | null>(null);

  useEffect(() => {
    api
      .get<{ status: 'INACTIVE' | 'ACTIVE' | 'DISABLED' }>(`/api/qr/${code}`)
      .then((res) => {
        if (res.status === 'DISABLED') {
          setPendingStage('disabled');
          setStatusChecked(true);
          return;
        }
        if (res.status === 'ACTIVE') {
          return api.get<DetailsData>(`/api/qr/${code}/details`).then((details) => {
            setDetailsData(details);
            setPendingStage('details');
            setStatusChecked(true);
          });
        }
        setPendingStage('inactive-prompt');
        setStatusChecked(true);
      })
      .catch(() => {
        setStage('invalid');
        setStatusChecked(true);
      });
  }, [code]);

  useEffect(() => {
    if (statusChecked && pendingStage && stage === 'loading') {
      setStage(pendingStage);
    }
  }, [statusChecked, pendingStage, stage]);

  if (stage === 'loading') {
    return (
      <CardShell>
        <p className="text-center text-[#5F5E5E] text-sm">Loading...</p>
      </CardShell>
    );
  }

  if (stage === 'invalid') {
    return (
      <CardShell>
        <div className="text-center space-y-2">
          <QrCodeIcon className="w-10 h-10 text-[#9CA3AF] mx-auto" />
          <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">QR Code Not Recognized</h1>
          <p className="text-sm text-[#5F5E5E]">
            This code isn&apos;t registered in our system. If you believe this is an error, please contact support.
          </p>
        </div>
      </CardShell>
    );
  }

  if (stage === 'disabled') {
    return (
      <CardShell>
        <div className="text-center space-y-2">
          <ShieldOff className="w-10 h-10 text-[#D6272C] mx-auto" />
          <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">This QR is Disabled</h1>
          <p className="text-sm text-[#5F5E5E]">Please contact the support team.</p>
        </div>
      </CardShell>
    );
  }

  if (stage === 'inactive-prompt') {
    return (
      <CardShell>
        <div className="text-center space-y-4">
          <div className="flex items-center justify-center mx-auto">
            <img src={carIcon} alt="" className="w-24 h-24 object-contain" />
          </div>
          <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">Activate This QR Tag?</h1>
          <p className="text-sm text-[#5F5E5E]">
            This tag hasn&apos;t been claimed yet. Activate it to link it to your vehicle, personal details, and
            emergency contact.
          </p>
          <button
            onClick={() => setStage('wizard')}
            className="w-full h-[52px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95 flex items-center justify-center gap-2"
          >
            Yes, Activate <ArrowRight className="w-4 h-4" />
          </button>
          <p className="text-xs text-[#8B5CF6]">
            If you need any help please{' '}
            <a
              href={`https://wa.me/${WHATSAPP_SUPPORT_NUMBER}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-bold underline hover:text-[#7C3AED] cursor-pointer"
            >
              click here WhatsApp Live Support
            </a>
          </p>
        </div>
      </CardShell>
    );
  }

  if (stage === 'wizard') {
    return (
      <CardShell>
        <ActivationWizard
          code={code}
          onDone={(result) => {
            setDetailsData(result);
            setStage('success');
          }}
        />
      </CardShell>
    );
  }

  if (stage === 'success') {
    return (
      <CardShell>
        <div className="text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-[#FFED00] flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-9 h-9 text-[#1B1C1C]" />
          </div>
          <h1 className="font-['Rubik'] font-bold text-xl text-[#1B1C1C]">QR Activated!</h1>
          <p className="text-sm text-[#5F5E5E]">
            Your sticker <span className="font-bold text-[#1B1C1C]">{code}</span> is now live. Anyone who scans it
            can contact you securely.
          </p>
          <button
            onClick={() => setStage('details')}
            className="w-full h-[48px] bg-[#FFED00] hover:bg-[#e0ac00] rounded-lg font-bold text-[#1B1C1C] shadow-xs transition-colors cursor-pointer active:scale-95 flex items-center justify-center gap-2"
          >
            Preview Your QR Page <ArrowRight className="w-4 h-4" />
          </button>
          <a
            href="/"
            className="w-full h-[48px] border border-[#1B1C1C] rounded-lg font-bold text-[#1B1C1C] cursor-pointer flex items-center justify-center gap-2"
          >
            Go to Dashboard
          </a>

          <div className="text-left space-y-2 pt-2">
            <p className="text-xs font-bold text-[#5D5F5F]">What&apos;s next?</p>
            <ul className="text-xs text-[#5F5E5E] space-y-1.5 list-disc list-inside">
              <li>Stick it on your vehicle — place the sticker where it&apos;s easily visible.</li>
              <li>Your number stays private — scanners contact you via WhatsApp/call, they never see your phone number.</li>
              <li>Customize in your dashboard — toggle call masking, update vehicle details, manage contacts.</li>
            </ul>
          </div>
        </div>
      </CardShell>
    );
  }

  if (stage === 'details' && detailsData) {
    if (callChoice) {
      return (
        <CallVerifyModal
          code={code}
          target={callChoice.target}
          method={callChoice.method}
          platePrefix={detailsData.vehicle.registration.replace(/#+$/, '')}
          onClose={() => setCallChoice(null)}
        />
      );
    }
    // The owner chose to add their number plate later, so there is nothing for a scanner to verify against yet.
    const platePending = detailsData.vehicle.registration === 'Not added yet';
    return (
      <>
        {platePending && (
          <p className="max-w-xl mx-auto mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
            This owner hasn&apos;t added their vehicle number yet, so calling and messaging aren&apos;t available for this tag right now.
          </p>
        )}
        <ScanResultCard
          label={`QR Code ${code}`}
          owner={detailsData.owner}
          vehicle={detailsData.vehicle}
          emergencyContacts={detailsData.emergencyContacts}
          onChooseMethod={(target, method) => {
            if (!platePending) setCallChoice({ target, method });
          }}
        />
      </>
    );
  }

  return null;
};
