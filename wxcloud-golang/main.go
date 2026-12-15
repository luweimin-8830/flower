package main

import (
	"context"
	"log"
	"os"
	"time"

	"wxcloud-golang/db"
	"wxcloud-golang/db/bridge"
	"wxcloud-golang/handler"
	"wxcloud-golang/service"
	"wxcloud-golang/telemetry"

	"github.com/gin-gonic/gin"
)

const (
	defaultServiceName = "plants"
	defaultEndpoint    = "pl.ap-shanghai.apm.tencentcs.com:4319"
	defaultToken       = "unZyTAhCEYVnKsKBSxGu"
	defaultEnvironment = "production"
)

func main() {
	cfg := telemetry.Config{
		ServiceName: envOrDefault("OTEL_SERVICE_NAME", defaultServiceName),
		Endpoint:    envOrDefault("OTEL_EXPORTER_OTLP_ENDPOINT", defaultEndpoint),
		Token:       envOrDefault("OTEL_TOKEN", defaultToken),
		Environment: envOrDefault("OTEL_ENVIRONMENT", defaultEnvironment),
	}

	tp, err := telemetry.Init(context.Background(), cfg)
	if err != nil {
		log.Printf("Warning: OpenTelemetry init failed: %v", err)
	} else {
		log.Println("✅ OpenTelemetry initialized via telemetry.Init")
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := telemetry.Shutdown(ctx, tp); err != nil {
				log.Printf("Error shutting down tracer provider: %v", err)
			}
		}()
	}

	if err := bridge.Init(); err != nil {
		log.Fatal(err)
	}
	if !bridge.Enabled() {
		if err := db.Init(); err != nil {
			log.Fatalf("mysql init failed: %+v", err)
		}
	}
	if !bridge.Enabled() || os.Getenv("FLOWER_REMIND_WORKER") == "1" {
		service.StartRemindWorker()
	}

	r := gin.Default()
	telemetry.UseMiddleware(r, cfg.ServiceName)

	r.GET("/", handler.IndexHandler)

	api := r.Group("/api")
	if bridge.Enabled() {
		api.Use(func(c *gin.Context) {
			actor := c.GetHeader("X-WX-OPENID")
			if actor == "" {
				c.AbortWithStatus(401)
				return
			}
			c.Request = c.Request.WithContext(bridge.As(c.Request.Context(), actor))
			c.Next()
		})
	}
	{
		api.POST("/login", handler.UserLoginHandler)
		api.POST("/user/update", handler.UpdateUserHandler)
		api.POST("/remind/add", handler.AddRemindHandler)
		api.POST("/weather", handler.GetWeatherHandler)
		family := api.Group("/family")
		{
			family.POST("/", handler.GetFamilyHandler)
			family.POST("/sort", handler.SortFamilyHandler)
			family.POST("/switch", handler.SwitchFamilyHandler)
			family.POST("/delete", handler.DeleteFamilyHandler)
			family.POST("/update", handler.UpdateFamilyHandler)
			family.POST("/add", handler.CreateFamilyHandler)
			family.POST("/join", handler.JoinFamilyHandler)
		}

		plant := api.Group("/plant")
		{
			plant.POST("/", handler.GetPlantHandler)
			plant.POST("/list", handler.GetPlantsHandler)
			plant.POST("/dead/list", handler.GetDeadPlantsHandler)
			plant.POST("/add", handler.CreatePlantHandler)
			plant.POST("/delete", handler.DeletePlantHandler)
			plant.POST("/update", handler.UpdatePlantHandler)
			log := plant.Group("/log")
			{
				log.POST("/add", handler.CreatePlantLogHandler)
				log.POST("/list", handler.GetPlantLogsHandler)
				log.POST("/delete", handler.DeletePlantLogHandler)
				log.POST("/update", handler.UpdatePlantLogHandler)
				log.POST("/detail", handler.GetSingleLogHandler)
			}
		}
		tag := api.Group("/tag")
		{
			tag.POST("/", handler.GetTagListHandler)
			tag.POST("/add", handler.CreateTagHandler)
			tag.POST("/delete", handler.DeleteTagHandler)
			tag.POST("/update", handler.UpdateTagHandler)
			tag.POST("/sort", handler.SortTagHandler)
		}
		care := api.Group("/care")
		{
			care.POST("/", handler.GetCareListHandler)
			care.POST("/add", handler.AddCareHandler)
			care.POST("/update", handler.UpdateCareHandler)
			care.POST("/delete", handler.DeleteCareHandler)
			care.POST("/sort", handler.SortCareHandler)
		}
		image := api.Group("/image")
		{
			image.POST("/check", handler.CheckImageHandler)
			image.POST("/add", handler.SaveImageHandler)
		}
		chart := api.Group("/chart")
		{
			chart.POST("/pie", handler.GetChartDataHandler)
			chart.POST("/bar", handler.GetCareChartHandler)
			chart.POST("/price", handler.GetPriceChartHandler)
		}
	}
	log.Fatal(r.Run(":80"))
}

func envOrDefault(key, fallback string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return fallback
}
