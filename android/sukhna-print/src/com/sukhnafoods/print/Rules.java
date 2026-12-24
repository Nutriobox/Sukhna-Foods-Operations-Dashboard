package com.sukhnafoods.print;

/** 1.1.0: which printer a job goes to, and how label printers are reported. Pure: tested without Android
 *  (test/RulesTest.java). */
final class Rules {
    private Rules() {}
    static final int CTL_PORT = 9104;                       // Sukhna Print Bridge 4.0 control door
    static final String LIST = "SUKHNA LIST", TO = "SUKHNA TO ";

    /** null = the old way (the bridge's main door, printer chosen by its make), "" = to the named printer through the
     *  control door, else the reason nothing is printed.
     *  A sticker never goes to a printer nobody chose: several label printers and no name = not printed. */
    static String route(boolean label, String printer, int labelPrinters) {
        boolean named = printer != null && printer.length() > 0;
        if (!label) return null;                            // slips: as before
        if (named) return printer.matches("[A-Za-z0-9_-]{3,40}") ? "" : "the job names a printer this app cannot read: nothing printed";
        if (labelPrinters > 1) return "this screen has " + labelPrinters + " label printers and the job does not say which one: nothing printed. "
                + "Choose the printer for big and small stickers of this screen on the dashboard (Calibrate Printer)";
        return null;
    }

    static String name(String model) {
        return model != null && model.matches("[A-Za-z0-9 _-]{2,30}") ? "TSC " + model.trim() : "TSC printer";
    }

    /** What the dashboard reads the serial from: "USB 1203:0272 serial TEAT26160179". */
    static String detail(String usb, String serial, boolean allowed) {
        String s = serial != null && serial.matches("[A-Za-z0-9_-]{3,40}") ? "serial " + serial
                : allowed ? "serial not read (is the printer switched on?)" : "not allowed yet: tap OK on the box on this screen";
        return "USB " + (usb == null ? "" : usb) + " " + s;
    }
}
