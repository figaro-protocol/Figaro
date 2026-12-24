import { IconFrame, type IconProps } from "@/components/icons/IconFrame";

export default function Bell(props: IconProps) {
    return (
        <IconFrame {...props}>
            <path d="M15 17h5l-1.405-1.405A2.032 2.032 0 0 1 18 14.158V11a6 6 0 1 0-12 0v3.159c0 .538-.214 1.055-.595 1.436L4 17h11z" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </IconFrame>
    );
}
