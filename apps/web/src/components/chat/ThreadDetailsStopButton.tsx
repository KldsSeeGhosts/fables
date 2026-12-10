import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The composer's red stop square, sized for the details panel. */
export function ThreadDetailsStopButton(props: {
  readonly label: string;
  readonly tooltip: string;
  readonly showLabel?: boolean;
  readonly disabled: boolean;
  readonly onStop: () => void;
}) {
  return (
    <SharedTooltipTrigger
      label={props.tooltip}
      render={
        <Button
          variant="pill"
          size={props.showLabel ? "xs-pill" : "icon-sm-pill"}
          aria-label={props.label}
          disabled={props.disabled}
          onClick={(event) => {
            event.stopPropagation();
            props.onStop();
          }}
        />
      }
    >
      <span aria-hidden className="size-2.5 rounded-xs bg-error-foreground" />
      {props.showLabel ? props.label : null}
    </SharedTooltipTrigger>
  );
}
