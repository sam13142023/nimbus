import { useId } from "react";

const ECHO_CLOUD_PATH = "M20.88 49.43H49.86A11.21 11.21 0 0 0 52.34 27.28A16.62 16.62 0 0 0 19.72 24.78A12.35 12.35 0 0 0 20.88 49.43Z";
const MAIN_CLOUD_PATH = "M15.5 52.5H46A11.8 11.8 0 0 0 48.61 29.19A17.5 17.5 0 0 0 14.27 26.56A13 13 0 0 0 15.5 52.5Z";

export function NimbusMark({ size = 32, className = "" }: { size?: number; className?: string }) {
	const uid = useId().replace(/:/g, "");
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 64 64"
			fill="none"
			aria-hidden="true"
			className={className}
		>
			<defs>
				<linearGradient id={`${uid}-cloud`} x1="8" y1="14" x2="52" y2="52" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#c2e9fb" />
					<stop offset="100%" stopColor="#a1c4fd" />
				</linearGradient>
				<linearGradient id={`${uid}-mb`} x1="36" y1="33" x2="36" y2="46.2" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#ffffff" stopOpacity="0.5" />
					<stop offset="100%" stopColor="#ffffff" stopOpacity="0.3" />
				</linearGradient>
				<linearGradient id={`${uid}-mbl`} x1="42" y1="33" x2="42" y2="46.2" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
					<stop offset="100%" stopColor="#ffffff" stopOpacity="0.28" />
				</linearGradient>
				<linearGradient id={`${uid}-mfs`} x1="21" y1="30.2" x2="21" y2="46.2" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#ffffff" stopOpacity="0.78" />
					<stop offset="100%" stopColor="#ffffff" stopOpacity="0.6" />
				</linearGradient>
				<linearGradient id={`${uid}-mfl`} x1="31" y1="30.2" x2="31" y2="46.2" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#ffffff" />
					<stop offset="100%" stopColor="#f2f8ff" />
				</linearGradient>
			</defs>
			<path d={ECHO_CLOUD_PATH} fill={`url(#${uid}-cloud)`} fillOpacity="0.45" />
			<path d={MAIN_CLOUD_PATH} fill={`url(#${uid}-cloud)`} />
			<circle cx="39" cy="25.4" r="4.85" fill="#ffffff" fillOpacity="0.26" />
			<circle cx="39" cy="25.4" r="3.3" fill="#ffffff" />
			<path d="M26.2 46.2L38 33L46.4 46.2H26.2Z" fill={`url(#${uid}-mb)`} />
			<path d="M37.8 46.2L39.1 39.8L38 33L46.4 46.2H37.8Z" fill={`url(#${uid}-mbl)`} />
			<path d="M14.8 46.2L25.5 30.2L28.2 38.5L26.5 46.2H14.8Z" fill={`url(#${uid}-mfs)`} />
			<path d="M25.8 46.2L27.6 38.5L25.5 30.2L37.2 46.2H25.8Z" fill={`url(#${uid}-mfl)`} />
		</svg>
	);
}

export function UploadIllustration({ className = "" }: { className?: string }) {
	const uid = useId().replace(/:/g, "");
	return (
		<svg width="60" height="46" viewBox="0 0 64 50" fill="none" aria-hidden="true" className={className}>
			<defs>
				<linearGradient id={`${uid}-c`} x1="10" y1="8" x2="52" y2="44" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#c2e9fb" />
					<stop offset="100%" stopColor="#a1c4fd" />
				</linearGradient>
			</defs>
			<path d="M22.5 40.5H48.5A10 10 0 0 0 50.7 20.7A14.8 14.8 0 0 0 21.5 18.5A11 11 0 0 0 22.5 40.5Z" fill={`url(#${uid}-c)`} fillOpacity="0.38" />
			<path d="M17.5 43H45A10.5 10.5 0 0 0 47.3 22.2A15.6 15.6 0 0 0 16.4 19.9A11.6 11.6 0 0 0 17.5 43Z" fill={`url(#${uid}-c)`} />
			<path
				d="M31 36.5V23.5m0 0-5 5M31 23.5l5 5"
				stroke="#ffffff"
				strokeWidth="2.4"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

export function EmptyGalleryIllustration({ className = "" }: { className?: string }) {
	return <NimbusMark size={72} className={className} />;
}
